# Threat Velocity Radar

The radar ranks threat actors by a single, explainable **velocity score** and plots them on an animated radar. The closer an actor sits to the centre, the bigger the threat right now.

Reference: https://medium.com/@t3l3m3try/threat-velocity-radar-87a2ca1bb018

![Threat Velocity Radar](docs/radar.gif)

## Quick start

Requires Node.js 20.19+ or 22.12+.

```bash
npm install
npm run dev
```

Then open http://localhost:55421.

## Data

The radar reads two CSV files in [`data/`](data/):

- `threat_actors.csv`: `id,type`. The type sets the sector and colour.
- `incidents.csv`: `id,date,threat_actor,impact,sophistication`. Dates are DD/MM/YYYY. Impact and sophistication are optional scores from 0 to 100.

The included data is **synthetic**: the group names are real, but every incident is made up. Run `npm run test-data` to generate a new set. It overwrites both files.

## How the score works

```
Velocity = Frequency × Trend × Recency
```

- **Frequency**: incidents weighted by severity, losing half their weight every 6 months.
- **Trend**: incidents in the last 6 months against the 6 before. It can double a score or halve it.
- **Recency**: every quiet month since the last incident pulls the score down.

Fixed thresholds place each actor in a ring: Critical (12+), High (6–12), Medium (2–6) or Low. A triangle pointing at the centre means the actor is accelerating, one pointing away means it is decelerating, and a square means it is stable.

Click an actor to see its 24-month path and the incidents behind its score.

![Actor drill-down](docs/drilldown.png)

## License

[MIT](LICENSE)
