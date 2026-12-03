# ScaleSketch

ScaleSketch is a standalone, local-first 2D geometry sketching web app. It is intentionally isolated from the BYOD Secure DNS repository.

## What it does

- Draws lines, rectangles, circles, and ellipses on a canonical millimetre model.
- Adds associative aligned, horizontal, vertical, angle, radius, and diameter dimensions. Measurement points use the enabled Snap choices, and dimension labels can be dragged without changing the measured geometry.
- Snaps to endpoints, midpoints, centres, quadrants, edges, intersections, grid, horizontal/vertical axes, and perpendicular feet.
- Constructs perpendicular, tangent, secant, and chord lines. Tangent, chord, and secant relations update when their circle changes.
- Supports exact X/Y entry, numeric property editing, pan/zoom, undo/redo, and keyboard shortcuts.
- Autosaves locally and imports/exports JSON. SVG and PNG exports include dimensions; SVG includes a physical verification bar.
- Adapts to narrow screens while keeping exact-coordinate entry accessible.
- Includes a separate 3D pipe-route estimator. Click or drag in the plan, enter X/Y/Z in metres, and rotate the 3D view. Select a bend in the point table or plan, then assign a 45° or 90° elbow. An assigned elbow counts when it matches the 3D change in travel direction within 0.01°. Edits retain the assignment for review if the angle changes.

### Pipe branches and materials

1. Select a point between two segments in the plan or point table and click **เริ่มแขนงสามทาง**. Each point can host one outgoing branch.
2. Place the first branch waypoint on the plan or enter X/Y/Z and click **เพิ่มจุด**. Use coordinate entry for a vertical segment whose endpoints share X/Y. Waypoints can be added to the new branch in the same way. Branch and waypoint IDs, such as B1 and B1.1, appear on both views and in the point table.
3. Use **เพิ่มจุดใน** to switch where new points are added. Edit any point by selecting it. Moving a tee point moves the start of its attached branch. **ย้อนกลับ** restores the previous route, including the branches.

The estimate adds the centreline length of every segment across the main and branch routes. It counts an equal-size 90° tee when the two segments of the parent route are straight through (180°) and the first branch segment is perpendicular to both in 3D, within 0.01°. Junctions outside this tolerance are flagged for review. A branch junction uses the tee checks in place of elbow classification. All paths share the outside diameter, and the quantities use centreline lengths before fitting takeoffs or bend allowances.

JSON export and browser autosave preserve the branch connections and fitting assignments. Existing version 1 files open normally, and routes with branches are saved as version 2.

## Run locally

```powershell
npm.cmd run dev
```

Open `http://127.0.0.1:4175`.

To use another port:

```powershell
npm.cmd run dev -- 4176
```

## Verify

```powershell
npm.cmd run check
npm.cmd test
```

The drawing model uses real-world units independently from screen pixels and zoom.

Browser QA scripts are in `tests/browser-*.js` and cover core workflows, circle constructions, import/export, responsive accessibility, and a 1,000-object performance sample. They are intended to be run with Playwright CLI against a local preview.

## Publish with GitHub Pages

This repository is prepared to publish its static site automatically. The Pages artifact is the tracked `dist/` folder; its asset paths are relative, so it works whether the repository is named `scalesketch` or something else.

1. Create an empty repository on GitHub, then push this workspace to its `main` branch.
2. In the GitHub repository, open **Settings** → **Pages** and choose **GitHub Actions** as the source.
3. Open the **Actions** tab and wait for the **Deploy GitHub Pages** workflow to finish. You can also choose **Run workflow** there to deploy manually.
4. GitHub will show the published address in the workflow summary. For a project site it normally has this form: `https://<account>.github.io/<repository>/`.

Every push to `main` first checks the two JavaScript files for syntax errors and then deploys `dist/`. The workflow is defined in `.github/workflows/deploy-pages.yml`; it does not require a local build step or package installation.

### First push

After selecting the GitHub repository address, run the following from this folder (replace the placeholder with the repository URL):

```powershell
git add .
git commit -m "Initial ScaleSketch GitHub Pages site"
git branch -M main
git remote add origin https://github.com/<account>/<repository>.git
git push -u origin main
```

## Scope

This version is a precise 2D estimator and simple geometry drafting tool. It is not a CAD replacement: it does not provide layers, arbitrary Bézier paths, angle constraints, collaborative editing, or print-driver calibration. SVG includes a verification bar so physical output can be checked after printing.

Project files live in this standalone workspace and do not modify the BYOD Secure DNS repository.
