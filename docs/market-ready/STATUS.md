# Status

Read this first after any break. Updated 2026-12-29.

**Current direction:** free match highlights made on the customer's device (`/reel`),
and a paid player tracking report gated by prepaid credits (`VISION_REQUIRE_CREDITS`). Why, and the
arithmetic: [BUSINESS.md](BUSINESS.md). Payments: [PAYSTACK-SETUP.md](PAYSTACK-SETUP.md).
Older notes below that call billing sandbox-only are superseded.

## Where things stand

`main` includes everything up to PR #21 (`dfd3e3d`). Branch
`claude/pitchlens-mvp-8qhpP` carries later rounds; open a pull request to
deploy them. CI runs on pull requests and on `main` only.

A match now produces a Sofascore-style report:
- **Automatic, with coverage shown:** possession (shown above 60% of play
  followed, with unseen-play bounds; possession counts above 80%; possession
  now carries across unseen stretches between same-team controls, E15), field
  tilt, attack momentum.
- **Estimated from a random sample of checks:** passes, interceptions and
  tackles. Check about ten of each ("Check a sample") and the report shows
  ≈N with a 95% range; only shots and possible goals are key moments.
- **After pitch setup** (clicks once, a saved venue, or automatically when a
  saved venue's lines match a new match from the same fixed camera): shots,
  shot map, possible goals, heatmaps, average positions, live pitch view.
- **Human-confirmed:** goals, shot outcomes, the final score.
- **Ball accuracy and training:** label the ball on 150 frames per match; the
  report measures ball recall/precision; a Modal GPU job fine-tunes the ball
  model and keeps it only if held-out results improve (docs/BALL-TRAINING.md).
- **Highlights:** goals, possible goals and shots played back to back.
- **Open test site:** the access code is optional (unset = open to anyone with
  the link); the worker caps analyses at `VISION_MAX_JOBS_PER_DAY` (30).
- **GPU spend:** every GPU run (analysis, re-run, section, training) now
  records an estimated cost, for the operator only (`gpuRuns` in the job's
  status, `gpu-spend.json`, `/ops` → `gpuSpend`), and the optional
  `VISION_DAILY_GPU_BUDGET_USD` refuses new GPU starts once the last 24 hours
  reach it (E27). The figures are list-price estimates: the measured cost of a
  full match on an L4 is still open.
- **Original recordings:** uploads up to `VISION_MAX_BYTES` /
  `VISION_MAX_UPLOAD_MB` (2 GB); YouTube links step down 1080p → 720p → 480p
  to fit. Size the Railway volume to match.
- **Player load (the upload default, no ball model):** per-kit running
  distance estimate (camera pan removed, 1.8 m player scale), unvalidated.
- **Not offered:** player identities, per-player distance/speed, xG, PPDA.

## Improvement rounds (owner asked for 20, 13 October)

Each round: independent finders per area reproduce problems, a verifier tries
to refute each, then fixers apply the confirmed ones with regression tests and
every check runs. Rounds run in isolated worktrees, two at a time.
- Round 1 (correctness and security): 68 confirmed, 54 fixed (`c5c37ee`).
- Round 2 (end-to-end on real footage): 33 confirmed, 28 fixed (`781a053`).
  Uploads in progress survive a redeploy, and a redeploy no longer uses up a
  retry (round 5 made this hold on Railway: its 40-second drain window,
  `drainingSeconds` in railway.toml, lets the worker record a running job as
  interrupted by the shutdown, and each job records `RAILWAY_DEPLOYMENT_ID`, so
  a job an earlier deployment left unfinished counts as a redeploy even when
  that process was killed); Retry is offered only when it can work; the daily limit says when it
  lifts; reruns keep the team order and names and can switch on the ball
  search; footage and label frames expire when read, not only hourly;
  possession counts and momentum minutes are withheld on thin coverage;
  reviewer-logged shots count without a pitch setup.
- Round 3 (measured accuracy): in progress.

## Owner's 37-minute match (pipeline 2.5, 640x360 YouTube copy)

Ball observed in 25% of frames (median continuous sighting 2 frames); 2171
track fragments; 21 scene cuts; no pitch setup. Now: possession followed 76%
(shown, 60/40, bounds 45-69%; possession counts hidden below 80%, E17);
tackles "—" without a pitch setup; 0 key moments plus ~20 sample checks
instead of 354 moments. The root limit is the input: upload the original
recording.

## Evidence so far (see EXPERIMENTS.md)

- Event logic on human-labelled open tracking data (Metrica), held-out match,
  degraded like one 360p camera, with correct kit labels: pass F1 0.64,
  possession share error 0.8 points, possession agreement 92.3% on 89% of
  play; shot recall 67% (precision 34%, all shots go to review).
  Owner-like degradation (`--visible 0.4 --run 2 --team-flip 0.2 --camera
  broadcast`: ball seen in short bursts, 20% of track fragments with the wrong
  kit, panning uncalibrated view): pass attempt F1 0.63, interception
  precision 0.09 (E16).
  This validates the rules, not the vision; vision accuracy is unmeasured.
- Calibration: synthetic panning video with motion gaps stays within 0.5 m.
- Tracking: track IDs on a 3-minute clip 329 → 199 (97.5% of observations
  kept). The current engine result for that clip (336 fragments) gives 241
  player tracks after stitching (199 before E19, which joins fewer different
  players). On tracker-made fragments with known players, 63-78% of stitching
  links join the same player (31-40% before E19).
- Owner's 20 s GPU diagnostic of the night 5-a-side: ball in 91% of frames,
  possession followed for 54% of play (pre-calibration).

## 4 October: what changed (Claude)

- The report no longer shows an empty page until every moment is reviewed:
  checking about ten random detections of a type turns the rest into an
  estimate (≈N with a 95% range). The review asks for key moments only.
- Ball data engine: label the ball on 150 frames per match in the app; the
  report shows measured ball recall/precision for that match; a Modal GPU job
  fine-tunes the ball model on all labels and switches it on only if it
  validates better on held-out matches (docs/BALL-TRAINING.md).
- Tried and not adopted (EXPERIMENTS E13, E14): automatic pitch calibration by
  pose search; full-frame-rate ball trajectories without an appearance model.

## Current task

**Core features first, per owner instruction.** Pause secondary commercial work.
Fix upload/recovery, run real detection on the supplied footage, and verify the
report and video playback. Read [CORE-WORKFLOW.md](../CORE-WORKFLOW.md) for the
acceptance order and the 3 October real-video results. That check completed the
upload/inference/report path, but retained no ball track in its 20-second section;
automatic ball analytics remain a core unresolved gap.

## Blockers (owner)

1. Real footage with labels: 6-10 short clips and 2-3 full matches from the
   target venues (PUSHIT at Tekkerz), with final scores. Needed for any
   vision-level accuracy claim (RELEASE-GATES.md).
2. Venue facts: court dimensions, goal size, markings, camera height/lens,
   and whether the camera is fixed (the fixed-camera thresholds are only
   checked on synthetic video so far; DECISIONS.md).
3. Licensing decision on Ultralytics AGPL-3.0 before charging (DECISIONS.md).
4. Market confirmed: South Africa. No merchant account yet. Paystack test checkout
   and a sandbox ledger are prepared; merchant signup, test key and provider smoke
   test remain with the owner. Live billing remains disabled.

## Next commands

```bash
# backend tests
cd backend && .venv312/bin/python -m pytest tests -q -p no:cacheprovider \
  --ignore=tests/test_contracts.py --ignore=tests/test_pipeline.py
# event logic against labelled tracking data (clone metrica-sports/sample-data)
.venv312/bin/python scripts/evaluate_on_tracking_data.py PATH/sample-data/data --game 2 \
  --noise 0.3 --ball-noise 0.5 --drop 0.3 --feet-drop 0.3 --fragment 5
# owner-like footage; track stitching on simulated tracker fragments (~6 min)
.venv312/bin/python scripts/evaluate_on_tracking_data.py PATH/sample-data/data --game 2 \
  --visible 0.4 --run 2 --team-flip 0.2 --camera broadcast
.venv312/bin/python scripts/evaluate_on_tracking_data.py PATH/sample-data/data --game 2 --identity pan
# score a real analysed match against labels
.venv312/bin/python scripts/evaluate_match.py JOB_DIR labels.json --markdown report.md
# frontend
cd ../frontend && npx tsc --noEmit && npm run lint && npm run build && npx playwright test
```

## Next engineering steps (ordered)

1. Possession HMM (control / flight / dead states, forward-backward) tuned on
   degraded open data — recovers possession through ball dropouts.
2. Multi-frame heatmap ball detector (WASB soccer weights) as an extra
   candidate source on Modal; measure on labelled night frames.
3. Per-tracklet team posterior with keeper by penalty-area time; identity
   merge/split review so named player stats become possible.
4. Keyframe-homography camera motion for panning phone footage.


## Commercial hardening review — 28 September 2026

The calibration/review/evaluation work is a substantial improvement, but does not
pass the automatic-analytics launch gates. Tracking-data event tests are not
end-to-end video accuracy. Model coverage and a bootstrap interval do not validate
possession or shots. No commercial-ready claim is supported yet.

Implemented after reviewing main `1b51ffb`:

- Private match reads/writes require the existing browser ownership capability,
  including video, result, calibration, review, cancellation and venue creation.
  A match UUID/URL alone is no longer access. Proxy uses an HttpOnly SameSite
  cookie for media/export requests; GPU fetches have expiring per-video grants.
- Review requests have persisted idempotency IDs, retry safely after lost replies,
  and reject stale revisions from another tab. UI prevents concurrent submissions.
- Confirmed event counts are separated from pending candidates. Reviewed pass
  accuracy requires 20 confirmed passes. Possession shows observed control with
  missing-time sensitivity bounds, not a misleading accuracy interval.
- Customers can delete footage, detections, calibration, reviews, cached analysis
  and venue setups derived from that match. Active work must stop first.
- Failed/interrupted jobs can retry a complete saved upload, at most three total
  attempts. Hosted full matches require GPU by default; no silent slow CPU fallback.

Still required before commercial launch: account/organization identity and recovery,
transactional distributed jobs/quotas, account-bound live billing/refunds, model/data rights,
real held-out venue video evaluation, measured full-match GPU cost/latency, and a
customer pilot. Browser capabilities improve privacy but are not team accounts.
The filesystem worker remains single-process; do not scale replicas against the
same volume or call the review ledger a multi-node transactional database.

## South Africa payment preparation

Paystack/ZAR sandbox checkout, server verification and signed webhook settlement
are implemented with a persistent transactional SQLite test ledger. Duplicate
deliveries and browser returns cannot double-credit. No account/key has been
supplied and no provider transaction is verified yet. Live keys are refused;
sandbox credits do not purchase or unlock analysis. See [setup and launch gaps](PAYSTACK-SETUP.md).
