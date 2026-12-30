# How the AI watches a match, and why its answers are not lost or paid for twice

The browser cuts small still pictures out of the video, one every 1.5 seconds, and asks about them: 40 to 80 questions
for 40 minutes of football, 90 to 200 for a full match of 90. It puts the answers together
(`frontend/lib/reel/watch.ts`, `watched.ts`). The server (`frontend/app/api/watch/route.ts`) puts each question to the
AI. An answer costs about 5 to 20 US cents and takes from ten seconds to four minutes. A phone locks its screen or
loses its signal long before that.

## What must always hold

1. **An answer that was paid for is not paid for again that day**, however often the question is sent. A question has a
   name: the SHA-256 of what it asks and of its pictures. Browser and server work it out the same way (`questionHead`).
2. **It is not lost to a connection either.** The work goes on when the phone has gone, the answer is kept for a day,
   and the phone fetches it by name (`GET /api/watch?answer=…`) without sending the pictures again.
3. **A question the AI cannot answer is paid for four times a day at most.**
4. **Nobody spends the owner's money on matches without the access code**, and a question cannot cost more than the
   page's largest one (`MAX_SQUARES`). The self-test (`/api/watch/test`) is open to everybody: about two cents a day, a
   little more after a new deployment or if several copies of the site start at the same moment.
   The page sends the code as `x-pitchlens-access`. The owner's own tools may send it as `x-pitchlens-key`, from a store
   of secrets that never shows it; wrong ones count as guesses just the same.
5. **`WATCH_CALLS_PER_HOUR` holds for each running copy of the site.** It is a brake. The firm limit is the spend limit
   in the Anthropic Console.
6. **Every question leaves one line in the log**: kind, number of pictures, how it ended, seconds, tokens. Never
   anything about the match.

## How it works

`once(name, work)` in `frontend/lib/server/once.ts` does something at most once per name:

- In one running copy of the site, a second request joins the first.
- Other copies see a mark in Vercel's Runtime Cache that says "still at it", renewed every 15 seconds, and wait for the
  result. Only 45 seconds of silence mean that the copy is gone. Then the next request starts again.
- Two copies that begin in the same instant both leave a mark, look again after 0.3 seconds, and the one whose mark was
  covered steps back. A mark that did not arrive is left again before anything is paid for.
- The result goes into the same cache: answers for a day, failures for a minute. The site looks after three seconds
  whether an answer is still there, and writes it again if not: a mark that was slow to arrive may have covered it.

The cache says "not there" also when it is broken or slow. So one look at it is never believed when that would cost
money.

A request is answered within 25 seconds: with the answer, or with 202, "still working". Then the page asks by name.

## What can go wrong

| What happens | What follows |
| --- | --- |
| The phone loses its connection, locks, or Stop is tapped | The answer is kept; the next request gets it |
| The browser sends the same request twice | The second one joins the first |
| A copy of the site dies in the middle of a question | After 45 seconds the question is asked, and paid for, once more |
| Vercel's cache is empty, slow or switched off | Every copy still joins its own requests. The page notices that a question got lost and from then on waits for each answer on one connection |
| No signal at all | The page waits, for as long as it takes, and carries on by itself |
| A weak signal | Questions get smaller, so that each is sent in about a minute, and fewer go out at once |
| The phone takes the video decoder away (locked, another app) | The page notices that even a picture it could read before is gone, and waits until it is back. Only when that one can be read is a spot in the file called damaged |
| The AI has no usable answer to a question | It is asked once more. Then the rest goes on without it, and only a tap asks it again |
| The AI fails again and again on one question, quickly or slowly | After four failures the others go first. After three rounds without any success the page says which part is missing |
| The page is loaded again on a slow line | It remembers in what words each question went out, and asks in the same words before it cuts new ones |
| One of the page's own files does not arrive | The page loads itself again, once. If that does not help, or a video was already being chosen, it says so and offers a button. After 25 seconds without a sign it says that it is still loading |
| A video is chosen before the page's code has arrived | The page says that it opens as soon as it can, and opens it |
| The part that reads videos does not arrive | It is fetched as soon as the page runs, before a video is chosen, and asked for four times. After ten seconds of failures, or 45 of silence, the page says so, and another tap tries again |
| The same video in two tabs | One watches, the other says so |
| The credit runs out | The page says so and stops. The self-test is made again, also if it was good before |

`/api/watch/test` shows whether copies hear each other: `heard` is the last sign any copy left in the shared cache, and
whether it came from another one.

## How its answers become a score

`watched.ts` puts them together. Four rules decide the hard cases:

- **The score never rests on a guess.** A goal the AI is not sure of, one nobody has looked at closely, or one that two
  looks give to different teams is a question to the person. The highlights do not wait for the answer.
- **No goal disappears without a word.** The one exception is a doubtful goal up to 40 seconds after a certain one of the
  same team with no kick-off in between: that is the same goal, celebrated or replayed. If both looked certain, it is a
  question.
- **What looks like a goal before the first kick-off is always a question.** It may be a warm-up, or filming may have begun
  in the middle of the match.
- **A sign of a goal is followed up.** Players celebrating long after the last known goal, or a kick-off that no known
  goal explains, sends the AI looking at the time before it.

Possession is shown only if the ball could be seen in at least a third of the match. Below that it was wrong in tests.

The rules were tried on thousands of made-up matches with an AI that misses kick-offs, sees only celebrations or takes one
for a goal. With 15 % of the kick-offs missed, 2 of 19,651 goals vanished without a question although it had reported them.

## How well it watches

Measured on 29 short clips of known content (professional, amateur and futsal; fixed, panning and phone cameras). The
pictures and questions were exactly those the site sends, answered by Claude viewers who saw nothing else:

| | Clear cases | Right | Asked the person | Wrong kind | Missed |
| --- | --- | --- | --- | --- | --- |
| Goals | 11 | 7 | 3 | 0 | 1 |
| Shots and saves | 13 | 6 | 1 | 3 | 3 |
| Corners | 6 | 6 | | | 0 |

No goal was made up, and both kits were right in every clip. Possession was off by 1 to 11 points in the six clips that
show enough of the ball. This is a small sample: no whole match was measured, and the answers did not come through the
live API.
