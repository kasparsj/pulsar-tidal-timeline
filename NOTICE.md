# Pulsar Tidal Timeline

Copyright © 2026 Kaspars (kasparsj) and contributors. Distributed under the [GNU GPL version 3 only](LICENSE), without warranty.

`haskell/Timeline.hs` adapts `updatePattern` from [Tidal 1.10.1](https://hackage.haskell.org/package/tidal-1.10.1), `Sound.Tidal.Stream.Process`. Changes as of 2026-12-17: install restricted scores, track pattern identity and preserve structural metadata. `lib/boot.js` generates Tidal-style bindings for a private stream. Tidal and tidal-core (copyright © 2025 Alex McLean and contributors) declare GPL-3.0-only. The original Process.hs notice follows:

> Copyright (C) 2020, Alex McLean and contributors
>
> This library is free software: you can redistribute it and/or modify
> it under the terms of the GNU General Public License as published by
> the Free Software Foundation, either version 3 of the License, or
> (at your option) any later version.
>
> This library is distributed in the hope that it will be useful,
> but WITHOUT ANY WARRANTY; without even the implied warranty of
> MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
> GNU General Public License for more details.
>
> You should have received a copy of the GNU General Public License
> along with this library. If not, see <http://www.gnu.org/licenses/>.

Tidal, tidal-core and the [tidalcycles editor package](https://github.com/tidalcycles/pulsar-tidalcycles) are external prerequisites. Screenshots show the optional Clock dashboard and Timeline inside Pulsar. Third-party UI and marks belong to their respective owners.
