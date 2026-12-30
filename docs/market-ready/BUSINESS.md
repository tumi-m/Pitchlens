# What Pitchlens sells, and why it can pay

Updated 29 December 2026.

## The decision

The AI ball statistics are the least certain part of the product and the most expensive
to run. Teams share goals, not possession charts. So the product now has two halves:

| | Match highlights (`/reel`) | Player tracking (`/upload`) |
| --- | --- | --- |
| Price | Free | One prepaid credit |
| Runs on | The customer's own device | Railway and a Modal GPU |
| Cost to us per match | R0 | about US$0.19 at 360p, US$0.71 at 1080p (*projected*, [COST.md](../COST.md)) |
| Correct because | A person tags the goals | Estimates, shown with their coverage |
| Upload | None | The whole video |
| If a server is down | Still works | Waits |

Highlights bring people in: each video carries the name into a group chat. A report is
paid for before the GPU starts, so usage cannot cost more than it earns.

## The arithmetic (assumptions, not results)

Assumed: R18 to the dollar; Paystack 2.9% + R1, plus 15% VAT on the fee; R99 a report.
Check all three before setting a price. Income tax and your own VAT are left out.

| Per R99 report | 360p | 1080p |
| --- | ---: | ---: |
| Paystack | R4.45 | R4.45 |
| GPU | R3.42 | R12.78 |
| **Left over** | **R91.13** | **R81.77** |

Fixed costs, assumed US$40 a month (Vercel Pro, which commercial use requires, and a
small Railway worker with its volume): R720. **Eight or nine reports a month break even.**

## What would change this

- Nobody pays R99: the thing to test first. Highlights still cost nothing meanwhile.
- A venue or league that wants every match done may pay monthly. Nothing is built for
  that; sell it by hand once before building it.
- Real GPU cost: `/ops` records an estimate for each run since round 9. Replace the
  projection after the first ten matches.

## Measure

Highlights made cannot be counted: nothing leaves the device, by design. Watch visits to
`/reel` in Vercel, credits sold and spent in the ledger, and ask the first ten teams.
