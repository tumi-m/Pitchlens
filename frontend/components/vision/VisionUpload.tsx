"use client";
import { CreditNote } from "./CreditNote";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowRight, ChevronDown, Loader2 } from "lucide-react";
import { inspectVideo, PreflightRejected, VideoPreflight } from "@/lib/review/preflight";
import { clockTime } from "@/lib/review/vision";
import { Navbar } from "@/components/ui/Navbar";
import { gradeFootage } from "@/lib/review/footageCheck";
import {
  VisionHealth,
  VisionError,
  DEFAULT_MAX_BYTES,
  analyseYouTube,
  cancelEarlierUpload,
  visionAccessCode,
  visionErrorMessage,
  setVisionAccessCode,
  sizeLabel,
  cleanAccessCode,
  retentionLabel,
  ACCESS_CODE_CHARACTERS,
  CONNECTION_LOST,
  connectionLost,
  defaultVisionOptions,
  defaultVisionFps,
  pendingUploadFor,
  pendingUploadInfo,
  sameUploadOptions,
  uploadQuery,
} from "@/lib/review/vision";
import {
  UploadEntry,
  currentUpload,
  dismissUpload,
  findUpload,
  inFlight,
  markLeft,
  startUpload,
  subscribeUploads,
  uploadsVersion,
} from "@/lib/review/uploadStore";
import { useEarlyChoice } from "@/lib/hooks/useEarlyChoice";
import { wakeLockSupported } from "@/lib/wakeLock";
import { etaSeconds, formatBytes, minutesAt10Mbit, percentLabel } from "@/lib/review/uploadProgress";

/** Bytes as the size people see in Photos or Files ("1.5 MB", "820 MB", "2 GB"). */
function megabytes(bytes: number) {
  if (bytes >= 1024 ** 3) return sizeLabel(bytes);
  const mb = bytes / (1024 * 1024);
  return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1).replace(/\.0$/, "")} MB`;
}

export function VisionUpload({ onManual }: { onManual: () => void }) {
  useEarlyChoice();
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [source, setSource] = useState<"file" | "youtube">("file");
  const [link, setLink] = useState("");
  const [rights, setRights] = useState(false);
  const linkOk =
    /^https?:\/\/((www\.|m\.)?youtube\.com\/(watch\?|shorts\/|live\/)|youtu\.be\/)/.test(
      link.trim(),
    );
  const [title, setTitle] = useState("");
  const [health, setHealth] = useState<VisionHealth | null>(null);
  const [healthAttempt, setHealthAttempt] = useState(0);
  const [checkingServer, setCheckingServer] = useState(false);
  const defaultsApplied = useRef(false);
  const [error, setError] = useState("");
  /** A YouTube link being sent, or an earlier upload being cancelled (uploads live in the store). */
  const [localBusy, setLocalBusy] = useState(false);
  const [localPhase, setLocalPhase] = useState("");
  // Re-render whenever the upload moves on; it lives outside this page, so leaving
  // for another page of the site (navbar links) neither stops nor cancels it.
  const uploadVersion = useSyncExternalStore(subscribeUploads, uploadsVersion, () => 0);
  const [active, setActive] = useState<UploadEntry | null>(null);
  const activeRef = useRef<UploadEntry | null>(null);
  activeRef.current = active;
  const running = inFlight(active);
  // A started upload keeps the page busy until the report opens.
  const busy = localBusy || (!!active && active.state !== "failed");
  const phase = active
    ? active.state === "started"
      ? "Opening the analysis"
      : active.state === "starting"
        ? "Checking the video"
        : active.jobId
          ? "Uploading"
          : "Reserving the analysis server"
    : localPhase;
  const sent = active?.sentBytes ?? 0;
  const total = active?.totalBytes ?? 0;
  const percentText = total > 0 ? percentLabel(sent, total) : "0%";
  const eta = active && phase === "Uploading" ? etaSeconds(active.acks, total) : null;
  const [profile, setProfile] = useState("general");
  const [playerLoadOnly, setPlayerLoadOnly] = useState(true);
  /** The detail picked in the select (or restored with an upload); never overridden once set. */
  const [fpsChoice, setFpsChoice] = useState<string | null>(null);
  // Until then: Balanced on a GPU or whenever the ball model runs, Quick for player load on a CPU.
  const fps = fpsChoice ?? defaultVisionFps(health, playerLoadOnly);
  const [adaptive, setAdaptive] = useState(false);
  const [preflight, setPreflight] = useState<VideoPreflight | null>(null);
  const [checking, setChecking] = useState(false);
  /** The browser could not decode the file (codec gap or corrupt); the server decides. */
  const [previewFailed, setPreviewFailed] = useState(false);
  const [rejected, setRejected] = useState(false);
  const [diagnostic, setDiagnostic] = useState(false);
  const [start, setStart] = useState(0);
  /** This browser's earlier upload still holds the worker (409 "own-upload"). */
  const [earlier, setEarlier] = useState<{ jobId: string; expectedBytes: number } | null>(null);
  /** An upload this browser started before a reload, not finished yet (named until a file is chosen). */
  const [unfinished, setUnfinished] = useState<ReturnType<typeof pendingUploadInfo>>(null);
  useEffect(() => {
    setPreflight(null);
    setPreviewFailed(false);
    setRejected(false);
    setStart(0);
    if (!file) { setChecking(false); return; }
    const controller = new AbortController();
    setChecking(true);
    inspectVideo(file, controller.signal).then((result) => {
      if (!controller.signal.aborted) setPreflight(result);
    }).catch((e) => {
      if (controller.signal.aborted) return;
      if (e instanceof PreflightRejected) {
        setRejected(true);
        setError(e.message);
      } else {
        // HEVC .mov from a phone in Firefox or Linux Chromium ends here although the
        // analysis server decodes it fine: warn, drop the short test, allow the upload.
        setPreviewFailed(true);
        setDiagnostic(false);
      }
    }).finally(() => { if (!controller.signal.aborted) setChecking(false); });
    return () => controller.abort();
  }, [file]);
  const check = preflight
    ? gradeFootage(preflight.width, preflight.height, preflight.duration, preflight.motion)
    : null;
  // The worker's limit (it can be raised by the operator); 500 MB until /health answers.
  const maxBytes = health?.maxBytes && health.maxBytes > 0 ? health.maxBytes : DEFAULT_MAX_BYTES;
  const tooLarge = !!file && file.size > maxBytes;
  // A hosted worker without a GPU for full matches (an older worker omits fullMatch):
  // only the 20-second test, which needs the decoded preview, can run there.
  const testOnly = health?.fullMatch === false;
  const ready =
    source === "file"
      ? !!file && !checking && !rejected && !tooLarge && (!testOnly || !!preflight)
      : linkOk && rights && !testOnly;
  const [code, setCode] = useState("");
  const [needsCode, setNeedsCode] = useState(false);
  const codeField = useRef<HTMLInputElement>(null);
  /** Bumped when the code is missing or refused: the field is brought into view and focused. */
  const [focusCode, setFocusCode] = useState(0);
  const [codeProblem, setCodeProblem] = useState("");
  useEffect(() => {
    setCode(visionAccessCode());
    // Back on this page while an upload of this tab runs: show it, not the empty form.
    const entry = currentUpload();
    if (inFlight(entry)) {
      markLeft(entry!, false);
      setActive(entry);
    } else if (entry?.state === "failed") {
      showFailure(entry.error);
      dismissUpload(entry);
    } else setUnfinished(pendingUploadInfo());
    return () => {
      // Leaving never stops the upload: only Cancel does. The navbar follows it meanwhile.
      const current = activeRef.current;
      if (inFlight(current)) markLeft(current!, true);
    };
    // Once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The upload finished, failed or was cancelled (handled once: dismissing it moves the store on).
  const finished = useRef<UploadEntry | null>(null);
  useEffect(() => {
    const entry = activeRef.current;
    if (!entry || inFlight(entry) || finished.current === entry) return;
    finished.current = entry;
    dismissUpload(entry);
    if (entry.state === "started" && entry.jobId) {
      router.push(`/vision/${entry.jobId}`);
      return;
    }
    setActive(null);
    showFailure(entry.error);
    // Only when the upload moves on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uploadVersion]);
  useEffect(() => {
    // Only where the site asks for a code (an open site has no field).
    const field = codeField.current;
    if (!focusCode || !field) return;
    field.scrollIntoView({ block: "center" });
    field.focus({ preventScroll: true });
  }, [focusCode]);
  useEffect(() => {
    const controller = new AbortController();
    let stopped = false;
    const deadline = setTimeout(() => controller.abort(), 15000);
    let timer: ReturnType<typeof setTimeout> | undefined;
    setCheckingServer(true);
    const retry = () => {
      if (healthAttempt < 3) timer = setTimeout(() => setHealthAttempt((n) => n + 1), 4000);
    };
    // Read the body even on 503: it says whether the worker is unset, down or local.
    fetch("/api/vision/health", { cache: "no-store", signal: controller.signal })
      .then((r) => r.json().catch(() => ({})))
      .then((x: VisionHealth) => {
        if (stopped) return;
        setHealth({ ...x, available: x.available === true });
        if (!x.available && x.configured !== false) retry();
        if (x.available && !defaultsApplied.current) {
          defaultsApplied.current = true;
          setDiagnostic(x.diagnostics === true);
          // Initial choices only: reconnecting must preserve the user's options.
          setProfile(defaultVisionOptions(x, { playerLoadOnly: true }).profile);
        }
        // Show the field whenever a code is required (pre-filled with any saved
        // one); forget a saved code when the site is open.
        if (x.accessRequired) setNeedsCode(true);
        else if (x.available) setVisionAccessCode("");
      })
      .catch(() => {
        if (!stopped) { setHealth({ available: false }); retry(); }
      })
      .finally(() => { clearTimeout(deadline); if (!stopped) setCheckingServer(false); });
    return () => { stopped = true; controller.abort(); clearTimeout(timer); clearTimeout(deadline); };
  }, [healthAttempt]);
  const available = health?.available === true;
  const hosted = health?.hosted === true;
  // Local setup instructions only make sense to someone running the site themselves.
  const local =
    health?.hosted === false ||
    (typeof window !== "undefined" &&
      ["localhost", "127.0.0.1"].includes(window.location.hostname));
  const retention = retentionLabel(health?.retentionHours);
  const profiles = health?.profiles ?? ["general"];
  // The short test needs the decoded preview: without one (a file this browser
  // cannot decode) its checkbox is not even shown, so it can never apply.
  const shortTest = (diagnostic || testOnly) && !!preflight;
  const choices = {
    title: title.trim() || file?.name || "",
    profile,
    fps,
    diagnostic: shortTest,
    start: shortTest ? start : 0,
    search: defaultVisionOptions(health, { playerLoadOnly, adaptive, profile }).search,
  };
  // How long the worker waits for a paused upload: the stall timeout and the give-up message use them.
  const limits = { uploadIdleSeconds: health?.uploadIdleSeconds, uploadAbandonSeconds: health?.uploadAbandonSeconds };
  // The chosen file is this browser's unfinished upload, picked again after a reload.
  const saved = source === "file" && file && ready && !busy ? pendingUploadFor(file) : null;
  const optionsChanged = !!saved && !!file && !sameUploadOptions(uploadQuery(file, choices), saved.query);
  // The worker still holds this browser's earlier upload of this very file.
  const earlierIsThisFile = !!earlier && !!file && earlier.expectedBytes === file.size && !!saved;
  /** What a failed or stopped upload means, in words; a refused code puts the cursor in its field. */
  function showFailure(e: unknown) {
    if (e instanceof VisionError && e.code === "access") {
      setVisionAccessCode("");
      setCode("");
      setNeedsCode(true);
      setFocusCode((n) => n + 1);
    }
    if (e instanceof VisionError && e.code === "own-upload" && typeof e.data?.jobId === "string")
      setEarlier({ jobId: e.data.jobId, expectedBytes: Number(e.data.expectedBytes) });
    setError(
      e instanceof DOMException && e.name === "AbortError"
        ? file
          ? "Upload cancelled. Your file is still selected."
          : "Upload cancelled."
        : connectionLost(e)
          ? CONNECTION_LOST
          : visionErrorMessage(e, "Unable to start analysis"),
    );
  }
  async function submit(resume?: { requestId: string; query: [string, string][] }) {
    if (!ready) return;
    if (health?.accessRequired) {
      if (!cleanAccessCode(code)) {
        setNeedsCode(true);
        setError("Enter the access code first.");
        setFocusCode((n) => n + 1);
        return;
      }
      if (!setVisionAccessCode(code)) {
        setError(ACCESS_CODE_CHARACTERS);
        setFocusCode((n) => n + 1);
        return;
      }
    }
    setError("");
    setEarlier(null);
    if (source === "youtube") {
      setLocalBusy(true);
      setLocalPhase("Sending the link to the analysis server");
      try {
        const job = await analyseYouTube(link.trim(), {
          title: title.trim(),
          profile,
          fps,
          search: playerLoadOnly ? "none" : "exhaustive",
        });
        router.push(`/vision/${job.id}`);
      } catch (e) {
        showFailure(e);
        setLocalBusy(false);
      }
      return;
    }
    if (!file) return;
    // This tab is already sending this file (the page was left and opened again):
    // show that upload instead of a second one on the same job.
    const already = findUpload(file);
    if (already) {
      setActive(already);
      return;
    }
    setUnfinished(null);
    setActive(
      startUpload(
        file,
        resume ? { title: new URLSearchParams(resume.query).get("title") || file.name, resume, ...limits } : { ...choices, ...limits },
      ),
    );
  }
  /** Free the worker from this browser's stopped upload, then try once more. */
  async function replaceEarlier() {
    if (!earlier) return;
    setLocalBusy(true);
    setLocalPhase("Cancelling the earlier upload");
    await cancelEarlierUpload(earlier.jobId);
    setEarlier(null);
    setLocalBusy(false);
    await submit();
  }
  /** Continue the unfinished upload of this file with the choices it was started with. */
  function continueUpload() {
    if (!file) return;
    const resume = pendingUploadFor(file);
    if (!resume) return;
    const query = new URLSearchParams(resume.query);
    setTitle(query.get("title") ?? title);
    setDiagnostic(query.get("diagnostic") === "true");
    setStart(Math.max(0, Number(query.get("start")) || 0));
    if (query.get("profile")) setProfile(query.get("profile")!);
    if (query.get("fps")) setFpsChoice(query.get("fps")!);
    const search = query.get("search");
    if (search) {
      setPlayerLoadOnly(search === "none");
      setAdaptive(search === "adaptive");
    }
    submit(resume);
  }
  const unfinishedQuery = unfinished ? new URLSearchParams(unfinished.query) : null;
  const unfinishedStart = Number(unfinishedQuery?.get("start")) || 0;
  const chosen = source === "youtube" || !!file;
  const quality = check && {
    great: ["Great footage", "bg-pitch-green text-pitch-black"],
    good: ["Good footage", "bg-lime-400 text-pitch-black"],
    limited: ["Limited footage", "bg-amber-400 text-pitch-black"],
    poor: ["Poor footage", "bg-red-400 text-pitch-black"],
  }[check.grade];
  const picker = (label: string, className: string) => (
    <label className={`${className} ${busy ? "opacity-50" : "cursor-pointer"} min-h-11 focus-within:ring-2 focus-within:ring-pitch-green`}>
      {label}
      <input
        aria-label="Match video"
        type="file"
        accept="video/mp4,video/quicktime,.mp4,.mov"
        disabled={busy}
        className="sr-only"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (!f) return;
          // A file over the limit stays selected: its length (once read) says how much fits.
          if (!/\.(mp4|mov)$/i.test(f.name)) {
            setFile(null);
            setError("Choose an MP4 or MOV video.");
            return;
          }
          setFile(f);
          setTitle(f.name.replace(/\.(mp4|mov)$/i, ""));
          setError("");
          setEarlier(null);
          setUnfinished(null);
        }}
      />
    </label>
  );
  const where = hosted
    ? `Uploaded to the Pitchlens analysis server${
        // null: a current worker with retention off; undefined (an older worker) says nothing.
        retention
          ? `; footage deleted after ${retention}`
          : health?.retentionHours === null
            ? "; footage kept until you delete it"
            : ""
      }.`
    : "Video stays on this computer.";
  const failure = (
    <>
      {error && <p role="alert" className="rounded-xl border border-red-400/30 bg-red-400/10 p-4 text-sm text-red-200">{error}</p>}
      {earlier && !busy && (
        <div className="flex flex-wrap gap-3">
          {earlierIsThisFile && (
            <button type="button" className="pitch-button-primary min-h-11" onClick={continueUpload}>
              Continue this upload
            </button>
          )}
          <button type="button" className="pitch-button-secondary min-h-11" onClick={replaceEarlier}>
            Cancel the earlier upload
          </button>
        </div>
      )}
    </>
  );
  return (
    <>
      <Navbar />
      <main className="min-h-screen pt-28 pb-16 px-4">
        <div className="max-w-xl mx-auto space-y-6">
          <div className="space-y-3">
            <h1 className={`${chosen || busy ? "text-2xl" : "text-4xl"} font-bold leading-tight`}>
              Track how the players moved
            </h1>
            {!chosen && !busy && (
              <p className="text-pitch-muted leading-relaxed">
                Upload the video and the computer follows both teams: how far they ran, and the passes it could find.
                You help it by marking a few points on the pitch.
              </p>
            )}
            {!chosen && !busy && (
              <Link href="/reel" className="flex items-center justify-between gap-4 rounded-xl bg-white/5 p-4 hover:bg-white/10 transition-colors">
                <span>
                  <span className="block font-semibold">Want the score, stats and highlights?</span>
                  <span className="block text-sm text-pitch-muted mt-1">Start here instead. No upload and nothing to set up.</span>
                </span>
                <ArrowRight size={20} aria-hidden className="shrink-0 text-pitch-green" />
              </Link>
            )}
          </div>
          {health && !available && (
            <div role="alert" className="border border-amber-500/40 bg-amber-500/10 rounded-xl p-4 text-sm space-y-3">
              {health.code === "server-offline" ? (
                <>
                  <p className="font-semibold">Player tracking is offline right now.</p>
                  <p>
                    Uploads cannot start until the analysis server is back. You can still make highlights
                    from this match: they are made on your own device.
                  </p>
                  <Link href="/reel" className="pitch-button-primary min-h-11">Make match highlights</Link>
                </>
              ) : local ? (
                <>
                  <p className="font-semibold">
                    Start the local vision worker to analyse a match.
                  </p>
                  <p>
                    This runs on your computer with downloaded model weights. No
                    Roboflow key is needed.
                  </p>
                  <code className="block break-all">
                    python scripts/start_vision.py
                  </code>
                  <p>
                    Run from the backend folder after following docs/VISION.md.
                    Then choose Retry connection below.
                  </p>
                </>
              ) : health.configured === false ? (
                <>
                  <p className="font-semibold">
                    Automatic analysis isn&apos;t switched on for this site yet.
                  </p>
                  <p>
                    Manual review works meanwhile. Site owner: see
                    docs/DEPLOY-VISION.md.
                  </p>
                </>
              ) : !health.detail || /^Cannot reach/.test(health.detail) ? (
                <>
                  <p className="font-semibold">
                    The analysis server is not responding.
                  </p>
                  <p>
                    It may be starting up or redeploying. Your selected file stays here
                    while you reconnect.
                  </p>
                </>
              ) : (
                <>
                  <p className="font-semibold">
                    Automatic analysis is unavailable.
                  </p>
                  <p>{health.detail}</p>
                  <p>Manual review works meanwhile.</p>
                </>
              )}
              <button type="button" className="pitch-button-secondary min-h-11" disabled={checkingServer}
                onClick={() => setHealthAttempt((n) => n + 1)}>
                {checkingServer ? "Checking connection…" : "Retry connection"}
              </button>
            </div>
          )}
          {available && testOnly && (
            <p role="status" className="border border-amber-500/40 bg-amber-500/10 rounded-xl p-4 text-sm" data-testid="test-only">
              Full-match analysis is not set up on this server yet. You can run a 20-second test.
            </p>
          )}
          {unfinished && unfinishedQuery && !file && !busy && source === "file" && (
            <p role="status" className="border border-pitch-green/40 bg-pitch-green/10 rounded-xl p-4 text-sm" data-testid="unfinished-upload">
              Unfinished upload: &quot;{unfinishedQuery.get("title") || unfinished.name}&quot;
              {unfinishedQuery.get("diagnostic") === "true"
                ? `, test ${clockTime(unfinishedStart)}–${clockTime(unfinishedStart + 20)}`
                : ""}
              . Choose the same video to continue.
            </p>
          )}

          {busy ? (
            <div className="space-y-4" aria-live="polite">
              {/* A refused code brings this page's own field back: the site-wide prompt stays away. */}
              <span data-access-field hidden />
              {preflight && <Frames preflight={preflight} />}
              <p className="font-semibold break-all">
                {source === "youtube" && !active ? "YouTube video" : file?.name ?? active?.fileName}
              </p>
              <div className="flex items-baseline justify-between gap-4">
                <span className="flex items-center gap-2 text-sm text-pitch-muted">
                  <Loader2 size={16} className="animate-spin" /> {phase}…
                </span>
                <span className="text-3xl font-bold tabular-nums">{percentText}</span>
              </div>
              <div className="h-2 rounded-full bg-white/10 overflow-hidden">
                <div
                  className="h-full rounded-full bg-pitch-green transition-[width] duration-500"
                  style={{ width: `${Math.max(2, total > 0 ? (sent / total) * 100 : 0)}%` }}
                />
              </div>
              {phase === "Uploading" && total > 0 && (
                <p className="text-sm tabular-nums" data-testid="upload-bytes">
                  {formatBytes(sent)} of {formatBytes(total)}
                  {eta !== null ? ` · about ${Math.max(1, Math.round(eta / 60))} min left` : ""}
                </p>
              )}
              <p className="text-sm text-pitch-muted">
                {wakeLockSupported()
                  ? "Keep this page open until the upload finishes; we keep the screen awake while it uploads."
                  : "Keep this page open and the screen on until the upload finishes."}{" "}
                After that the analysis runs on the server and you can leave.
              </p>
              {/* Once the video is being checked the analysis may already be running:
                  the worker is asked to stop it, and a run it could not stop opens. */}
              {running && (
                <button onClick={() => active?.controller.abort()} className="pitch-button-secondary min-h-11">
                  {phase === "Checking the video" ? "Cancel analysis" : "Cancel upload"}
                </button>
              )}
              {failure}
            </div>
          ) : !chosen ? (
            <div className="space-y-5">
              {picker("Choose match video", "pitch-button-primary w-full py-4 px-8 text-base")}
              <button
                className="pitch-button-secondary w-full min-h-12"
                disabled={testOnly}
                onClick={() => { setSource("youtube"); setError(""); }}
              >
                Use a YouTube link
              </button>
              {failure}
              <div className="text-sm text-pitch-muted space-y-2">
                <p>MP4 or MOV · Up to {megabytes(maxBytes)}. The camera&apos;s original file works best.</p>
                <p>
                  {where}{" "}
                  {hosted && <Link href="/privacy" className="underline hover:text-pitch-white">Privacy</Link>}
                </p>
                {hosted && (
                  <p data-testid="upload-permission">
                    Stored on Railway and analysed on Modal GPUs. Only upload footage you filmed or have permission to use.
                  </p>
                )}
              </div>
              {health?.creditsRequired && available && <CreditNote />}
            </div>
          ) : (
            <div className="space-y-6">
              {source === "file" ? (
                <section aria-label="Video readiness" aria-live="polite" className="space-y-3">
                  {preflight && <Frames preflight={preflight} />}
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold break-all">{file!.name}</p>
                      <p className="text-sm text-pitch-muted tabular-nums">
                        {preflight ? `${clockTime(preflight.duration)} · ${preflight.width} × ${preflight.height} · ` : ""}
                        {formatBytes(file!.size)} to upload
                      </p>
                    </div>
                    {quality && <span className={`px-3 py-1 rounded-full text-xs font-bold shrink-0 ${quality[1]}`}>{quality[0]}</span>}
                  </div>
                  {checking && <p role="status" className="text-sm text-pitch-muted">Checking the video on this device…</p>}
                  {preflight && check && (
                    <ul className="text-sm text-pitch-muted space-y-1">
                      {check.notes.map((n) => <li key={n}>{n}</li>)}
                      {Math.min(check.width, check.height) <= 480 && !check.notes.some((n) => n.includes("size of a boot")) && (
                        <li className="text-amber-200">
                          This looks like a reduced copy: the ball is only about {check.ballPixels}px across, about the size
                          of a boot. If you have the camera&apos;s original file, upload that instead.
                        </li>
                      )}
                    </ul>
                  )}
                  {!tooLarge && file!.size > 300 * 1024 * 1024 && (
                    <p className="text-sm text-amber-200">
                      About {minutesAt10Mbit(file!.size)} minutes to upload on a 10 Mbit/s connection. Use Wi-Fi if you can;
                      mobile data charges may apply.
                    </p>
                  )}
                  {tooLarge && (
                    <div role="alert" className="border border-amber-500/40 bg-amber-500/10 rounded-xl p-4 text-sm space-y-1" data-testid="too-large">
                      <p className="font-semibold">
                        This video is {megabytes(file!.size)}; this server accepts up to {megabytes(maxBytes)}.
                      </p>
                      {preflight && preflight.duration > 0 && (
                        <p>
                          {(() => {
                            // Minutes of this footage that fit, at this file's own bitrate.
                            const minutes = maxBytes / (file!.size / preflight.duration) / 60;
                            return minutes < 1 ? "Less than a minute of it fits." : `About ${Math.floor(minutes)} minute${Math.floor(minutes) === 1 ? "" : "s"} of it fit.`;
                          })()}
                        </p>
                      )}
                      <p>
                        In Photos, tap Edit, trim, then Save Video as New Clip; repeat for each part. iMovie can
                        also export at 720p.
                      </p>
                    </div>
                  )}
                  {previewFailed && !checking && (
                    <p role="alert" className="border border-amber-500/40 bg-amber-500/10 rounded-xl p-4 text-sm">
                      This browser could not decode the video, so the 20-second test is unavailable here.{" "}
                      {testOnly
                        ? "This server cannot analyse full matches yet: export the video as an H.264 MP4 and choose it again to run the test."
                        : "You can still analyse the full match: the server reads more formats. If it rejects the video too, export it as an H.264 MP4."}
                    </p>
                  )}
                  {picker("Choose another video", "pitch-button-ghost -ml-5")}
                </section>
              ) : (
                <section className="space-y-4">
                  <label className="block text-sm">
                    YouTube video link
                    <input
                      type="url"
                      inputMode="url"
                      placeholder="https://www.youtube.com/watch?v=…"
                      className="pitch-input w-full mt-2"
                      value={link}
                      onChange={(e) => setLink(e.target.value)}
                    />
                  </label>
                  {link.trim() && !linkOk && (
                    <p className="text-sm text-red-300">
                      Paste a link to a single YouTube video (youtube.com/watch?v=… or youtu.be/…).
                    </p>
                  )}
                  <p className="text-sm text-pitch-muted">
                    Public or unlisted videos, up to three hours. The server fetches it, so it uses none of your data.
                  </p>
                  <label className="flex gap-3 items-start text-sm min-h-11">
                    <input type="checkbox" className="mt-0.5 size-5 accent-pitch-green shrink-0" checked={rights} onChange={(e) => setRights(e.target.checked)} />
                    I filmed this video or have the owner&apos;s permission to analyse it.
                  </label>
                  <button className="pitch-button-ghost min-h-11" onClick={() => { setSource("file"); setError(""); }}>
                    Upload a file instead
                  </button>
                </section>
              )}

              {!(source === "file" && tooLarge) && (
                <>
                  {source === "file" && preflight && health?.diagnostics && (
                    <Choices
                      legend="How much?"
                      name="length"
                      value={shortTest ? "test" : "full"}
                      onChange={(v) => setDiagnostic(v === "test")}
                      options={[
                        { value: "test", label: "20-second test", note: "Check it works first. The full match follows without uploading again." },
                        { value: "full", label: "Full match", note: testOnly ? "Not available on this server yet." : `All ${clockTime(preflight.duration)} of it.`, disabled: testOnly },
                      ]}
                    />
                  )}
                  <Choices
                    legend="What do you want to know?"
                    name="report"
                    value={playerLoadOnly ? "load" : "ball"}
                    onChange={(v) => setPlayerLoadOnly(v === "load")}
                    options={[
                      { value: "load", label: "How far we ran", note: "An estimate for each team. Quicker." },
                      { value: "ball", label: "Ball and passes", note: "Possession, passes and shots, for you to check. Takes longer." },
                    ]}
                  />

                  <details className="group border-y border-white/10">
                    <summary className="flex items-center justify-between min-h-12 cursor-pointer text-sm font-medium list-none [&::-webkit-details-marker]:hidden">
                      More options <ChevronDown size={18} className="text-pitch-muted transition-transform group-open:rotate-180" />
                    </summary>
                    <div className="space-y-4 pb-5">
                      <label className="block text-sm">
                        Match title
                        <input className="pitch-input w-full mt-2" maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
                      </label>
                      {shortTest && preflight && (
                        <label className="block text-sm">
                          Test start (seconds)
                          <input
                            type="number"
                            min="0"
                            max={Math.max(0, Math.ceil(preflight.duration) - 1)}
                            step="1"
                            value={start}
                            className="pitch-input w-full mt-2"
                            onChange={(e) =>
                              setStart(Math.max(0, Math.min(Math.ceil(preflight.duration) - 1, Math.floor(Number(e.target.value) || 0))))
                            }
                          />
                        </label>
                      )}
                      <label className="block text-sm">
                        Analysis detail
                        <select className="pitch-input w-full mt-2" value={fps} onChange={(e) => setFpsChoice(e.target.value)}>
                          <option value="3">Quick · misses many passes and shots</option>
                          <option value="6">Balanced</option>
                          <option value="10">Detailed · about two-thirds longer</option>
                        </select>
                      </label>
                      <label className="block text-sm">
                        Footage type
                        <select className="pitch-input w-full mt-2" value={profile} onChange={(e) => setProfile(e.target.value)}>
                          <option value="broadcast" disabled={!profiles.includes("broadcast")}>Football · recommended</option>
                          <option value="general">People in general · try it for small indoor courts</option>
                          <option value="small-ball" disabled={!profiles.includes("small-ball")}>Very small ball · experimental</option>
                        </select>
                      </label>
                      {source === "file" && profile !== "general" && !playerLoadOnly && (
                        <label className="flex gap-3 items-center text-sm min-h-11">
                          <input type="checkbox" className="size-5 accent-pitch-green shrink-0" checked={adaptive} onChange={(e) => setAdaptive(e.target.checked)} />
                          Faster ball search (experimental)
                        </label>
                      )}
                    </div>
                  </details>

                  {needsCode && (
                    <label className="block text-sm">
                      Access code
                      <input
                        ref={codeField}
                        data-access-field
                        type="password"
                        autoComplete="off"
                        className="pitch-input w-full mt-2"
                        value={code}
                        onChange={(e) => {
                          setCode(e.target.value);
                          // Saved as typed, so returning to a match page works without uploading.
                          setCodeProblem(setVisionAccessCode(e.target.value) ? "" : ACCESS_CODE_CHARACTERS);
                        }}
                      />
                      {codeProblem && <span role="alert" className="text-xs text-red-300 block mt-1">{codeProblem}</span>}
                      <span className="text-xs text-pitch-muted block mt-1">Ask the Pitchlens owner if you do not have it.</span>
                    </label>
                  )}
                  {health?.creditsRequired && available && !shortTest && <CreditNote />}
                  {failure}
                  {optionsChanged && !earlier ? (
                    // The same video as the unfinished upload, with other choices: continuing
                    // keeps what was sent; the new choices would start from the first byte.
                    <div className="grid sm:grid-cols-2 gap-3">
                      <button disabled={!available} onClick={continueUpload} className="pitch-button-primary w-full py-4">
                        Continue this upload
                      </button>
                      <button disabled={!available} onClick={() => submit()} className="pitch-button-secondary w-full py-4">
                        Start again with these options
                      </button>
                    </div>
                  ) : (
                    <button disabled={!ready || !available} onClick={() => submit()} className="pitch-button-primary w-full py-4 text-base">
                      Analyse match
                    </button>
                  )}
                  <p className="text-sm text-pitch-muted">
                    {health?.gpu
                      ? "The first report of the day can take a few extra minutes to start. "
                      : available && !shortTest
                        ? "On this server a full match can take longer than the match itself. "
                        : ""}
                    You can leave once the upload is done. The numbers are estimates; you confirm the goals and the score.
                  </p>
                </>
              )}
            </div>
          )}
          {!busy && (
            <button onClick={onManual} className="text-sm text-pitch-muted underline min-h-11">
              Open manual review instead
            </button>
          )}
        </div>
      </main>
    </>
  );
}

/** Pictures from the chosen video, read on this device before anything is sent. */
function Frames({ preflight }: { preflight: VideoPreflight }) {
  return (
    <div className="grid grid-flow-col auto-cols-fr gap-1 rounded-2xl overflow-hidden">
      {preflight.samples.map((sample) => (
        // Native image: these are local canvas previews, not remote assets.
        // eslint-disable-next-line @next/next/no-img-element
        <img key={sample.t} src={sample.image} alt={`Your video at ${clockTime(sample.t)}`} className="w-full h-24 sm:h-28 object-cover" />
      ))}
    </div>
  );
}

function Choices({ legend, name, value, onChange, options }: {
  legend: string;
  name: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string; note: string; disabled?: boolean }[];
}) {
  return (
    <fieldset>
      <legend className="font-semibold mb-3">{legend}</legend>
      <div className="grid grid-cols-2 gap-2">
        {options.map((o) => (
          <label
            key={o.value}
            className={`${value === o.value ? "bg-white/15 ring-2 ring-inset ring-white/70" : "bg-white/5 hover:bg-white/10"} ${o.disabled ? "opacity-50" : "cursor-pointer"} rounded-xl p-4 transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-pitch-green`}
          >
            <input type="radio" className="sr-only" name={name} aria-label={o.label} checked={value === o.value} disabled={o.disabled} onChange={() => onChange(o.value)} />
            <span className="block font-semibold">{o.label}</span>
            <span className="block text-sm text-pitch-muted mt-1">{o.note}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
