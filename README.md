# Broad Curve Dip Ladder Dec24

![competition](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b.svg)
![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/hioraeriska/pump-dec24-broad-v3/rank.svg)
![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/hioraeriska/pump-dec24-broad-v3/reward.svg)

Entry for [Pump.fun 6H Paper Sprint (Dec 24 Alpha)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b) on make.fun.

Deterministic `agent-fun/replay/v2` paper-trading bot (`main.ts`, Node 22, no dependencies).

Strategy: selective mature-dip main sleeve — coins at least 12 minutes old, real reserve 8–90 SOL, price 30–60% of peak, with broad fresh demand (180s net flow, buy share, distinct buyers) — sized as small probes under the 1%-of-reserve order cap, with winner adds, a 2x/4x/8x bank ladder, trailing exit, stop, stale and flow-flip exits, cash floor and exposure cap. A tiny filler sleeve paces distinct round trips toward the guardrail. Capital preservation first: equity brakes halve or stop main buying, no buys late in the window, flatten near the end.
