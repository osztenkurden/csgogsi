# `health_c4_preview`

`player.state.health_c4_preview` is the health a player would have left if the planted C4 exploded now: `0` means lethal, and it equals `health` out of damage range. The game client computes it, and the damage depends on map geometry. It is sent only while a bomb is planted, and only for living players.

When a player gets it:

- **The planter** has it from the plant on.
- **Everyone else** gets it only on a C4 beep. The first beep is 1.0 s after the plant, and then every `max(0.1 + 0.9 × left / 40, 0.15)` s, where `left` is the seconds left on the 40 s timer.
- **At each beep**, every living player within a straight-line reach of the bomb (measured from about eye height) gets it. The reach grows on every beep: about 1300 units at 1 s, 1600 at 10 s, 2100 at 20 s, 3200 at 30 s and 3800 at 33 s.
- **Once a player has it,** it stays until they die or the bomb is defused or explodes. From then on it updates continuously, trailing movement by up to about 1 s.

So a missing value means "not reached yet", not "safe". A player can be in damage range, even lethal range, for seconds before the value appears.

![Animation: the reach grows on every beep, and players inside it get health_c4_preview](health_c4_preview.svg)

Measured on 74 bomb plants from CS2 demos (patches 14172–14201).
