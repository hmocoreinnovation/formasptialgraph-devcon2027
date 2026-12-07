<a id="readme-top"></a>
<div align="center">

<a href="https://formaspatialgraph-devcon2027.pages.dev"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/media/banner.jpg"><img src="docs/media/banner.webp" alt="Spot Red Flags in Autodesk Forma with 2D and 3D Activity Embeddings" width="100%"></picture></a>

**Your Forma template dictates who can grant access to files through folder permissions. But how do you measure the exceptions across an enterprise when every project keeps its own activity log, separate from the others?**

<a href="https://formaspatialgraph-devcon2027.pages.dev"><img src="docs/media/readme/btn-site.png" alt="Open the landing page" height="44"></a>&nbsp;&nbsp;<a href="https://formaspatialgraph-devcon2027.pages.dev/#film"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/media/readme/btn-film-dark.png"><img src="docs/media/readme/btn-film-light.png" alt="Watch the class film" height="44"></picture></a>

[How it works](#how-it-works) · [Key code](#what-the-class-teaches) · [Design decisions](#design-decisions) · [Repository](#repository) · [References](#references)

</div>

<table align="center"><tr>
<td align="center" width="20%"><h3>3</h3><sub>LEARNING&nbsp;OBJECTIVES</sub></td>
<td align="center" width="20%"><h3>2</h3><sub>PROVEN&nbsp;IN&nbsp;CODE</sub></td>
<td align="center" width="20%"><h3>15</h3><sub>SOURCE&nbsp;FILES</sub></td>
<td align="center" width="20%"><h3>5,215</h3><sub>LINES&nbsp;OF&nbsp;CODE</sub></td>
<td align="center" width="20%"><h3>1</h3><sub>APS&nbsp;SERVICE</sub></td>
</tr></table>

## Overview

At Hermosillo, we mapped 5.34 million recorded Autodesk Forma actions across our projects. The events come from Data Connector extracts and each project’s activity records. We turn each event into a vector using details such as action, folder and author role. PaCMAP places those vectors in 2D or 3D, and links connect actions by the same person. We’ll lasso a cluster, see which roles and projects account for it, then open a record and check it against the access standard. We’ll also share a related test of which roles usually get access to similar folders, and why fine-tuning didn’t beat the pretrained model there.

- **Speaker:** Luis Eduardo Cortés González, Hermosillo
- **Event:** Autodesk DevCon 2027, class proposal
- **Stack:** TypeScript (Next.js, tRPC, React and WebGL) and Python for the embedding job; Vitest and pytest tests

## Demo

<a href="https://formaspatialgraph-devcon2027.pages.dev/#film"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/media/poster.jpg"><img src="docs/media/preview.webp" alt="Class film preview" width="100%"></picture></a>

<sub>Class film, 2 min 14 s: hover any dot to see who acted, play the activity week by week, regroup it by eleven fields and in 3D, then filter, lasso, follow one person, open one event and play one project. The full film plays on the [landing page](https://formaspatialgraph-devcon2027.pages.dev/#film).</sub>

<div align="right"><sub><a href="#readme-top">Back to top</a></sub></div>

## Week by week

<p align="center"><img src="docs/media/readme/weeks.webp" alt="The activity map grouped by author role, played one week at a time from June to September 2025: role clusters such as Architect, Owner and Administrador De Proyecto fill and empty as the weeks pass, with the playing week magnified in the corner." width="100%"></p>

<sub>The same map grouped by author role, played one week at a time (June to September 2025, 15 weeks). Each frame shows only that week's events; the corner magnifies the week label the tool shows.</sub>

<div align="right"><sub><a href="#readme-top">Back to top</a></sub></div>

## The lasso, in numbers

<p align="center"><img src="docs/media/readme/fig-3.jpg" alt="A lasso selection on the activity map with its breakdown panel: 521,702 of 2,671,586 events, by module and access level." width="100%"></p>

<p align="center"><img src="docs/media/readme/lasso-access.svg" alt="Bar chart of the same selection by access level: project admin 242,754 (47%), member 225,495 (43%), no membership record 38,594 (7.4%, unknown or unattributed), no module access 14,859 (2.8%)." width="100%"></p>

<sub>The published lasso selection (top) and its access levels as the panel counts them (below). n = 521,702 of the 2,671,586 events drawn; unknowns stay as their own bar. The chart is regenerated from <a href="docs/media/readme/lasso-selection.json">lasso-selection.json</a>.</sub>

## What the class teaches

| # | Learning objective | Evidence |
| :-: | --- | --- |
| 1 | Read a 2D or 3D activity embedding and use same-author links to trace related actions across a selection. | <img src="docs/media/readme/pill-code.png" alt="Proven in code" height="20"><br>[`dcIngest.ts`](lib/acc/dcIngest.ts) · [`accdsActivity.ts`](lib/acc/accdsActivity.ts) · [`compute_activity_embeddings.py`](scripts/compute_activity_embeddings.py) · [`activityUniversePayload.ts`](lib/server/activityUniversePayload.ts) · [`activityGraphData.ts`](app/(dashboard)/users/access-analysis/activity/activityGraphData.ts) · [`ActivityUniverse2D.tsx`](app/(dashboard)/users/access-analysis/activity/ActivityUniverse2D.tsx) · [`ActivityUniverse3D.tsx`](app/(dashboard)/users/access-analysis/activity/ActivityUniverse3D.tsx) |
| 2 | Use Forma activity logs to compare projects, then isolate the roles and actions behind a cluster you select. | <img src="docs/media/readme/pill-code.png" alt="Proven in code" height="20"><br>[`activitySelectionBreakdown.ts`](app/(dashboard)/users/access-analysis/activity/activitySelectionBreakdown.ts) · [`activitySelectionBreakdown.test.ts`](app/(dashboard)/users/access-analysis/activity/activitySelectionBreakdown.test.ts) · [`activity-universe.ts`](server/routers/activity-universe.ts) |
| 3 | Check a flagged event against a project standard and document the evidence for a finding or an allowed exception. | <img src="docs/media/readme/pill-film.png" alt="Shown in the class film" height="20"><br>In the film, not in code |

Key code, from the files above:

<details>
<summary><b>PaCMAP places every event’s feature vector in 2D or 3D.</b> <code>compute_activity_embeddings.py</code>, lines 361-367</summary>

```python
import pacmap

def fit() -> tuple[np.ndarray, float]:
    t = time.perf_counter()
    emb = pacmap.PaCMAP(n_components=args.components,
                        random_state=RANDOM_STATE).fit_transform(x)
    return np.asarray(emb, dtype=np.float64), time.perf_counter() - t
```

[View lines 361-367 on GitHub](scripts/compute_activity_embeddings.py#L361-L367)

</details>

<details>
<summary><b>Same-author links: each action joins that person’s previous one.</b> <code>activityGraphData.ts</code>, lines 231-247</summary>

```typescript
if (maxLinks <= 0 || authorCount <= 1) return new Float32Array(0);
const previous = new Int32Array(authorCount).fill(-1);
const out = new Float32Array(Math.min(maxLinks, renderedFullIndices.length) * 2);
let links = 0;

for (let rendered = 0; rendered < renderedFullIndices.length && links < maxLinks; rendered++) {
  const author = authorId[renderedFullIndices[rendered]];
  if (author === 0 || author >= authorCount) continue;
  const prior = previous[author];
  if (prior >= 0) {
    out[links * 2] = prior;
    out[links * 2 + 1] = rendered;
    links += 1;
  }
  previous[author] = rendered;
}
return out.slice(0, links * 2);
```

[View lines 231-247 on GitHub](app/(dashboard)/users/access-analysis/activity/activityGraphData.ts#L231-L247)

</details>

<details>
<summary><b>Counts every field across the lasso selection, keeping unknowns visible.</b> <code>activitySelectionBreakdown.ts</code>, lines 51-62</summary>

```typescript
for (const dim of ACTIVITY_DIMENSIONS) {
  const col = columns[dim.column];
  if (!col) continue;
  const labels = dimensionLabels(dim, dicts, projectNames);
  const counts = new Map<number, number>();
  let covered = 0;

  for (let k = 0; k < total; k++) {
    const id = col[fullIndices[k]] ?? 0;
    if (!dim.hasSentinel || id !== 0) covered += 1;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
```

[View lines 51-62 on GitHub](app/(dashboard)/users/access-analysis/activity/activitySelectionBreakdown.ts#L51-L62)

</details>

<div align="right"><sub><a href="#readme-top">Back to top</a></sub></div>

## How it works

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/media/diagram-dark.png"><img src="docs/media/diagram-light.png" alt="How it works: Autodesk Forma (Every project's activity log), then APS Data Connector (Extractions and project records: 5.34 million events), then PaCMAP embeddings (Each event becomes a vector, placed in 2D and 3D), then Lasso and breakdown (Which actions, roles and projects make a cluster), then The access standard (A person verifies the finding or the exception)." width="100%"></picture>

| APS API | Used for |
| --- | --- |
| Data Connector API | Requests and downloads the account’s activity extractions |

Also used, outside the public APS catalogue: **Activity log endpoint**. Reads each project’s activity log in 30-day windows, with a token from the user’s signed-in ACC web session.

<div align="right"><sub><a href="#readme-top">Back to top</a></sub></div>

## Design decisions

- **Explicit features, fixed seed.** Each event becomes a hashed one-hot vector of its fields (author role, company, modules and more); PaCMAP fits the full corpus with seed 42, and the 3D run reuses the same features and seed so both views agree. [`compute_activity_embeddings.py`](scripts/compute_activity_embeddings.py)
- **Windows the service accepts.** Activity is read in windows of at most 30 days, and each window ends a millisecond early so a boundary timestamp cannot be counted twice. [`accdsActivity.ts`](lib/acc/accdsActivity.ts)
- **A lasso costs no requests.** Every field’s breakdown is counted straight from the payload already in the browser, through the same labels the legend uses. [`activitySelectionBreakdown.ts`](app/(dashboard)/users/access-analysis/activity/activitySelectionBreakdown.ts)
- **Links are capped.** Same-author links stop at 20,000, enough to follow a person’s actions without trading away smooth zooming. [`activityGraphData.ts`](app/(dashboard)/users/access-analysis/activity/activityGraphData.ts)

<div align="right"><sub><a href="#readme-top">Back to top</a></sub></div>

## Repository

<details>
<summary>Folder tree</summary>

```text
app/
├── (dashboard)/
│   └── users/
│       └── access-analysis/
│           └── activity/
│               ├── activityGraphData.ts
│               ├── activitySelectionBreakdown.test.ts
│               ├── activitySelectionBreakdown.ts
│               ├── ActivityUniverse2D.tsx
│               └── ActivityUniverse3D.tsx
└── api/
    └── activity-universe/
        └── payload/
            └── route.ts
lib/
├── acc/
│   ├── accdsActivity.test.ts
│   ├── accdsActivity.ts
│   ├── accdsActivityMap.ts
│   ├── accdsToken.ts
│   └── dcIngest.ts
└── server/
    └── activityUniversePayload.ts
scripts/
├── compute_activity_embeddings.py
└── test_compute_activity_embeddings.py
server/
└── routers/
    └── activity-universe.ts
```

</details>

| File | Language | Lines | Role |
| --- | --- | --: | --- |
| [`dcIngest.ts`](lib/acc/dcIngest.ts) | TypeScript | 1,671 | Pulls the activity records from the APS Data Connector API (create extraction requests, wait for the jobs, download and load the data). |
| [`accdsActivity.ts`](lib/acc/accdsActivity.ts) | TypeScript | 159 | Reads each project's activity log from Autodesk's activity service in 30-day windows, with paging and parallel requests. |
| [`compute_activity_embeddings.py`](scripts/compute_activity_embeddings.py) | Python | 501 | Turns every event into a hashed one-hot vector (action, folder, author role, company, month and more) and places all of them in 2D and 3D with PaCMAP. |
| [`activityUniversePayload.ts`](lib/server/activityUniversePayload.ts) | TypeScript | 110 | Describes and reads the binary payload of positioned events that the map streams to the browser. |
| [`activityGraphData.ts`](app/(dashboard)/users/access-analysis/activity/activityGraphData.ts) | TypeScript | 281 | Builds the same-author links: bounded chains that join each person's actions. |
| [`ActivityUniverse2D.tsx`](app/(dashboard)/users/access-analysis/activity/ActivityUniverse2D.tsx) | TypeScript | 646 | Draws the 2D map and its links on the GPU. |
| [`ActivityUniverse3D.tsx`](app/(dashboard)/users/access-analysis/activity/ActivityUniverse3D.tsx) | TypeScript | 991 | Draws the same events in 3D. |
| [`activitySelectionBreakdown.ts`](app/(dashboard)/users/access-analysis/activity/activitySelectionBreakdown.ts) | TypeScript | 80 | Counts a lasso selection by every field the payload carries, such as action, module, author role, access level, project and author, with no extra requests. |
| [`activitySelectionBreakdown.test.ts`](app/(dashboard)/users/access-analysis/activity/activitySelectionBreakdown.test.ts) | TypeScript | 95 | Tests for the breakdown counts. |
| [`activity-universe.ts`](server/routers/activity-universe.ts) | TypeScript | 143 | Server queries behind the panel: one event's full record and the project names for a selection. |

<div align="right"><sub><a href="#readme-top">Back to top</a></sub></div>

## Screenshots

<table>
<tr>
<td width="50%" valign="top"><img src="docs/media/readme/fig-1.jpg" alt="The 2D activity map: millions of dots in a disc, mostly blue with orange regions around the edge, colored by module." width="100%"><br><sub><b>Fig. 1</b> The 2D map. One dot is one recorded action; similar actions land close together.</sub></td>
<td width="50%" valign="top"><img src="docs/media/readme/fig-2.jpg" alt="The activity map grouped by action, with labelled clusters such as View Entity, Upload Entity, Issue Create and Download Entity, joined by colored same-author links." width="100%"><br><sub><b>Fig. 2</b> Grouped by action. The lines join actions by the same person.</sub></td>
</tr>
</table>

<div align="right"><sub><a href="#readme-top">Back to top</a></sub></div>

## References

1. [ACC Data Connector field guide](https://aps.autodesk.com/en/docs/acc/v1/overview/field-guide/data-connector/), Autodesk Platform Services
2. [ACC Data Connector tutorials](https://aps.autodesk.com/en/docs/acc/v1/tutorials/data-connector/), Autodesk Platform Services
3. [Data Connector API: POST requests](https://aps.autodesk.com/en/docs/acc/v1/reference/http/data-connector-requests-POST/), Autodesk Platform Services
4. [Authentication API (OAuth 2.0) developer’s guide](https://aps.autodesk.com/en/docs/oauth/v2/developers_guide/overview/), Autodesk Platform Services
5. [Understanding How Dimension Reduction Tools Work: An Empirical Approach to Deciphering t-SNE, UMAP, TriMap, and PaCMAP for Data Visualization](https://jmlr.org/papers/v22/20-1061.html), Journal of Machine Learning Research, 2021
6. [PaCMAP: the reference implementation](https://github.com/YingfanWang/PaCMAP), GitHub

## Related classes

<table><tr>
<td width="50%" valign="top"><a href="https://immersiveviewer-devcon2027.pages.dev"><img src="docs/media/readme/related-immersiveviewer.jpg" alt="Immersive Viewer: Create Forma Issues Inside Unreal Engine with the Model Coordination API" width="100%"></a><br><b><a href="https://immersiveviewer-devcon2027.pages.dev">Immersive Viewer: Create Forma Issues Inside Unreal Engine with the Model Coordination API</a></b><br><sub><a href="https://github.com/hmocoreinnovation/immersiveviewer-devcon2027">Code on GitHub</a></sub></td>
<td width="50%" valign="top"><a href="https://formasequence-devcon2027.pages.dev"><img src="docs/media/readme/related-formasequence.jpg" alt="Forma Sequence: Build Your Construction Sequence in Revit. Play It Back with APS." width="100%"></a><br><b><a href="https://formasequence-devcon2027.pages.dev">Forma Sequence: Build Your Construction Sequence in Revit. Play It Back with APS.</a></b><br><sub><a href="https://github.com/hmocoreinnovation/formasequence-devcon2027">Code on GitHub</a></sub></td>
</tr></table>

## Notice

This repository supports a class proposal for Autodesk DevCon 2027. It holds a curated selection of the source files behind the class, as built at Hermosillo, and does not build or run on its own. Account, project, model and file identifiers are read from environment variables or replaced with placeholders; credentials are never stored in code.

© 2026 Hermosillo. All rights reserved.
