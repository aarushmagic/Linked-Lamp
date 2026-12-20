# Parametric lamp designer

## Product and acceptance plan

The deliverable is an optional tool on the public static site. A visitor can start on either hardware path in Gather your parts, open Lamp designs, choose the editor, see a working example, change it and download a printable pair. An existing owner can also download either part separately. No account, broker credentials, CAD software, server, third-party scripts, or uploads are involved. The gallery, AR models and photo editor remain independent.

### 1. Protect the hardware before drawing the shape

Use the checked-in **Standard** parts. The 100 mm PCB gets the M2.5 base. The 67 mm NeoPixel ring gets the slide-in Spokes base. For an unedited base, package exactly the STEP bytes embedded by `tools/build_designs.py` in `docs/lithophane/bases.js`. Never scale them, cut holes, move the electronics, or regenerate a base from a preview. The sensor recess, port, fasteners, ring ledges, wiring channels and board spacing are all part of these files.

| Contract | Source and check |
| --- | --- |
| Coordinate system | Millimetres, XY centred on the hex, ±X flats, touch circle at −X. PCB STEP positions use metres. The NeoPixel base STEP uses mm. |
| Base | Floor at −3, shoulder at 28.242, lip ends at 31.242. Visible height 31.242. The seated height is the shade height plus the visible height, counting the insertion only once. |
| Lip | Apothem 44.234282891114 mm, height 3 mm. Verify in each Standard base. |
| Socket | Reproduce the Standard 3in Diffuser apothems 44.5012596571347 inside and 44.9012596571347 outside. The opening is 89.002519 mm across flats. Nominal clearance per flat is 0.266977 mm. |
| Keep-out | Extrude both exact hexagons for the first 4 mm above the shoulder. Even the first 1 mm beyond the lip stays straight. Patterns, wall changes, letters and smoothing start above this region. |
| Compatibility | Limit claims to the supplied Standard pair. An old oversized NeoPixel base, a 6-inch PCB, an arm that surrounds a diffuser and a stackable collar are separate designs. No arbitrary STL or uncertified mounting profiles. |

Check the rim at both ends of the straight band, on all six flats and at all corners. Verify the annulus area and actual triangle normals. Compare decompressed STEP entries byte for byte against the two CAD files. A change to a base drawing requires another fit review and a rebuild of its embedded bytes and preview mesh.

### Base editing review

The Standard originals have two special faces and four plain exterior rectangles. Each plain rectangle consists of two CAD triangles bounded by four corner edges. Restricting edits to those rectangles avoids a fragile list of offsets for individual components. The controls for profile, depth, peak position and repeat count can never change an original vertex. The touch mark and port remain exposed even on the deepest profile.

1. Read the actual STEP bodies with OpenCascade using a linear deflection of 0.008 mm and angular deflection of 0.05 radians. Weld coincident positions at 0.0000001 mm, move the entire part up by 3 mm for printing, and store float32 vertex coordinates and indexed triangles. Preserve the original physical dimensions. Check for duplicate directed edges and unpaired edges.
2. Select only faces on the planes at 60°, 120°, 240° and 300° whose normals point out from the centre, with apothem 44.934282891114 mm. Require two triangles per face and four original corners at the expected coordinates. Stop the build if future CAD revisions change this structure.
3. For edited faces, create a 160 × 72 grid per face with a flat 1 mm border. Bridge its perimeter to the four unsplit original edges. One shared boundary on both sides of each seam prevents cracks and T-junctions. New points can only extend **outward** along the local normal. Each patch projects inside the boundary of its own face, clear of the adjacent controls. Keep the original floor and shoulder fully flat.
4. Offer Smooth, Fluted, Ripple and Diamond relief with maximum depth 0.5–6 mm. Peak height at 25–75% moves the bulge within the panel, with no change to the overall base height of 34.242 mm. Pattern repeats range from 3 to 16. Bound outward growth to 0.90 mm per vertical mm on the printable panels. The original USB bridge keeps its original geometry.
5. For a custom profile, supply **one** base STL in the ZIP. Standard keeps the original STEP. The separate base-only option always exports STL. At maximum relief, check that every protected facet is byte-identical to the corresponding unedited STL facet. A single connected mesh retains the USB tunnel. No loose overlay pieces are needed.
6. When switching hardware, retain the style, rebuild against the newly selected CAD mesh, and use the corresponding electronics in the filename and notes. Never convert the PCB model into a NeoPixel model by rescaling. The printed components keep the same vertical alignment across profiles.

### 2. Interaction and state

1. Pass the hardware choice between the catalog and editor in URL fragments so it stays local. Accept older hardware query links on entry. Default unknown hardware to PCB. Switching bases changes the preview and ZIP without changing the shade. Explain the protected hardware in the Base controls and the fit guide.
2. Open on a ribbed cylinder twisted 135° with 24 ribs. Provide visually distinct starting points including a plain cylinder. Applying a preset replaces shape and surface values together. Keep hardware, base styling and personal lettering. Offer undo, redo and a recoverable reset. Treat one slider drag as one edit. Camera and lighting stay separate from manufacturing parameters.
3. Pair range inputs with numeric values and units. Allow transient empty, minus and decimal input during editing. Commit only a finite value within range on the allowed step. Explain errors and keep a valid preview available. Use a single parameter schema for HTML limits, state, imports and geometry validation.
4. Reuse the Lithophane page’s navigation, type, spacing, controls, preview background, range inputs and inline download section. Use open columns with thin dividers. Organize shape, patterns, text and base so touch users can keep the model in view. Display height, actual footprint and whether steep details were softened. Use native buttons, text labels, keyboard focus, arrow-key rotation and named zoom/reset buttons. Support narrow screens, dark mode, pointer cancellation and keyboard-only use. No automatic motion.
5. Offer a downloadable ZIP and individual STL. Include editable versioned settings in the ZIP with a way to reopen them. Validate a bounded local JSON file against the schema before changing anything. Never merge arbitrary keys, load external links or use entered text in HTML or filenames. A corrupt file leaves the current design intact. No silent browser storage of personal text.

### 3. Parameter behaviour

| Parameter | Design intent and limits |
| --- | --- |
| Height and diameter | Shade height 60–180 mm. Nominal body diameter 80–150 mm at the unmodified cross section. Show measured extents separately. Ribs, curvature, socket and slope limits can change the envelope. |
| Profile | Circle or regular polygon with 4–16 sides. A polygon fits the diameter circle. Round corners progressively, soften the crown while keeping a flat printing surface. Signed curvature makes a waist or belly. |
| Twist | −180° to +180° over the active height. Rotate the profile and its ribs together. Explain rotational symmetry when nothing can show twist. Do not distort the mounting flats. |
| Ribs and spiral | Use 0–36 ribs, 0.5–5 mm deep. Zero switches ribs off. Otherwise use equally spaced rounded flutes. At zero twist they are vertical. An independent set of 0–12 helical bands has −2 to +2 turns and can run with or against the flutes. |
| Waves and texture | Use 0–10 waves, 0.5–4 mm deep. Choose Smooth, Linen, Diamond or Dimples. Add periodic surface detail with no seam. All controls displace the actual printable surface. No shader-only print features. |
| Lettering | Fit a short line or monogram on the touch side. Use up to ten printable ASCII characters in the bundled DM Sans font. Specify 10–26 mm text height, 30–70% vertical placement and 0.5–1.5 mm depth. Fit long text to the available arc, and shift the baseline inward on short lamps to allow for the ramps. Reserve a quieter region behind the letters, add material outside and retain an intact inside. Keep strokes away from the cap and socket. Show the front when editing. Empty or whitespace input removes the relief. |

### 4. Build one surface for display and manufacturing

- Use an ordered grid of fixed polar rays and increasing heights. Include every hex corner exactly by making the angular count a multiple of 12. Intersect the rays with the six flats at the socket. Rotate the *sampled profile* for twist so adjacent rows never exchange vertices or fold back. Every ring must have a positive radius.
- In assembly coordinates build a smooth transition from socket to body. Add signed curvature, polygon rounding, ribs, spirals, waves, texture and a bounded text height field. Use periodic angles around the seam. Sample more finely for text. Choose a bounded resolution even for very large sizes. Coalesce preview work with animation frames and use fewer samples while editing.
- Above the fixed 4 mm band, bring the ribs and spiral bands in over 6 mm. Round the hex corners over 12 mm on ribbed or spiralled cylinders. Blend the average radius over the longer distance required by the diameter change. These separate transitions keep a wide shade from carrying the flat faces far up its sides. The slope limit still applies to the combined surface.
- Constrain radial motion between rows in both directions, anchored at the socket. Avoid long unsupported shelves and skinny walls on steep flutes. Prefer a slightly softened result and report it in the preview and print notes. Keep an explicit gap between inner and outer surfaces, widen the body wall above the thin mounting band and keep letter relief outside. A fixed vertical ray lies on each side triangle, so the vertical rate of change along that ray bounds the triangle slope.
- Use identical angular and height partitions and matching diagonals for the shells. Join the rims with an annulus. Close the crown with two oppositely wound disks 1 mm apart, extending the outer profile to the bed. Use one shared vertex per grid point and modular seam indices. The solid has one connected boundary, no separate text shells, no crossing rays and no opening through the lid.
- Seat the shade on the matching indexed Standard mesh. Preview the assembly, the open shade and the bare base. Use a depth buffer, rotatable camera, soft shadow and optional illustrative illumination. Draw only on changes. The preview can use fewer triangles than the file. Its colors are illustrative.
- Rotate 180° about X for print coordinates, translating the flat crown to Z = 0. This preserves winding and keeps the text readable after assembly. Export binary STL in mm, including finite unit normals. Reject degenerate facets, incorrect winding, unsafe overhangs, a changed socket or an invalid shell before handing the file to the browser. Never send a partially written archive.

### 5. Export, failure handling and verification

| Scenario | Expected result |
| --- | --- |
| Rapid changes or repeated download | Capture one validated design, text mask and hardware selection. Prevent concurrent exports. Release object URLs. Re-enable controls on failure and keep edits. |
| Missing preview asset | Explain the missing view. A preview mesh must never be used as printable CAD. |
| Missing base, invalid geometry, unsupported input | No incorrect substitute or silent removal of text. Give an actionable message. |
| No ZIP compression support | Store the STL uncompressed and reuse the existing compressed STEP. Check names, sizes, CRCs and directory. |
| Limited memory or blocked download | Bound the triangle budget, show recoverable errors, offer standalone STL. Avoid guarantees about browser download completion. |
| Slicer and printer variation | Include orientation, dimensions, unit scale, thin-wall and solid-cap settings, base bridge and fit checks. Warn that actual clearance depends on the printer. |
| Regression checks | Run Node tests for the new model, original lithophane exports, catalog and AR. Exercise both hardware paths in Chromium, small/large viewports, mixed edits, undo/redo, invalid settings, text, reopening and real downloads. Inspect screenshots and parsed output. |
| Physical acceptance | Preview layers at the intended nozzle/line width. Confirm closed contours, text strokes and bed contact. Test the socket with cooled parts on each real base before promising physical fit. Check cable access, touch operation, stability and light diffusion. This last step needs a printer and hardware. |

## Design review before implementation

- **Mounting risk.** “PCB or NeoPixel” identifies the electronics. The shared socket has its own dimensions. Both current designs share a single opening. A shape scaled to 67 or 100 mm at the mouth would break the fit. Make the interface independent of every editable value and test the original files.
- **Shape risk.** A mathematically perfect smooth cylinder has no visible twist. Provide a ribbed example, keep vertical ribs possible and explain the plain case. For a short, sharply twisted polygon a simple loft can cross itself. Use fixed rays and bounded slopes. Derive actual sizes from vertices.
- **Text risk.** Independent font meshes can float or puncture a wall. A sampled emboss shares the shell and can be checked by the same tests. Use the same lettering basis in preview and export, with an explicit character limit. Account for the −X touch face and the print rotation.
- **Manufacturing risk.** A hollow shell with relief needs regular layers. Do not ship an ambiguous solid vase input. Carry forward the site's exact base assets and ZIP writer, with separate printing notes for this editor. A valid digital model cannot predict shrinkage, slicer gaps or legibility on a specific printer.
- **Release scope.** Keep this optional and isolated under `docs/`. Leave firmware, existing models, dashboards, gallery AR and photo workflow unchanged. No publishing, changes to hardware drawings or personal data collection are needed.

## Implementation and validation

- The public entry point is [designer.html](docs/designer.html). Start with the **Helix** preset, select the base exterior in **Base**, and verify the assembled lamp in **Assembly**. Inspect the original mounting details from above in the bare base view. The light switch affects preview shading only.
- GitHub Pages serves the static files in `docs/`. The page loads both base models, bundled fonts and all export code up front. Edits, local file imports and downloads work offline while the page stays open. A fresh visit to the hosted page requires its static files again. Opening `docs/designer.html` from a local copy of the site also works.
- The browser builds a local Blob worker from the loaded functions and sends inputs to it in memory. The same functions run on the main thread if workers are unavailable. Print resolution is 384 angular samples at up to 0.65 mm row spacing, rising to 720 and 0.42 mm with lettering. The preview uses half the angular resolution and twice the row spacing. Approximate extents update during editing. Printing.txt gives the final mesh dimensions.
- `Design.json` version 1 stores a single hardware key and a bounded set of parameters. The editor limits imports to 8 KiB and keeps 60 undo states. Open the extracted file, not the ZIP. Presets leave the current text and base intact. Reset restores the initial design on the selected hardware.
- After CAD changes, run `python tools/build_designs.py` and `python tools/build_designer_bases.py` with NumPy and cadquery-ocp. Review changes to both generated datasets and repeat the digital fit checks. The existing gallery's rounded preview coordinates are unsuitable for manufacturing.
- Run `node --test tools/designer.test.cjs tools/lithophane.test.cjs tests/lamp-ar.test.cjs` with Node 22.13 or newer. Tests check the source dimensions, hardware identity, protected facets, unit normals, edge pairing, Euler characteristic, positive volume, bed and rim geometry, emboss orientation, pattern controls, overhangs, schema, CRCs, archive contents and both output formats.
- Browser checks included the catalog hardware handoff, keyboard and pointer edits, invalid inputs, reopening a mixed design, reset, undo/redo, local file and HTTP downloads, light and dark themes and 320–1300 px layouts. Independent Trimesh and Manifold checks on the two generated pairs found closed solids and zero seated intersection volume. Cross sections at 13 heights per diffuser included the solid crown, cavity and mounting band.
- Bambu Studio successfully sliced the two edited bases, the 135° Helix, a polygonal diffuser with lettering and the test ring using an X1 Carbon 0.4 mm nozzle profile. The bases used 0.20 mm layers. The diffusers and ring used 0.15 mm layers, 0.40 mm lines and variable widths. For both diffusers and the ring, the G-code included six long extrusion moves on each of the final 23 layers.
- Before printing a full diffuser, choose **Fit and print settings → Download fit test ring**. The separate 4 mm high, open-ended STL reproduces both socket flats. Let the print cool and check the slide fit on the intended base. The digital checks leave physical clearance, light output, stability and fine text to verify on an actual printer.
