// Validate and rebuild at print resolution from a single snapshot. This can
// run in a worker on the site or directly when opened from the filesystem.
async function printDesign({ project, mask, standalone, baseOnly }) {
    const { hardware, design } = LampDesign.project(project.hardware, project.design);
    const modified = design.finish !== 'Standard';
    const makeBase = () => LampDesign.baseSTL(LampBase.mesh(hardware, design));
    if (baseOnly) return new Blob([makeBase()], { type: 'model/stl' });
    const model = LampDesign.mesh(design, mask);
    const bytes = LampDesign.stl(model);
    if (standalone) return new Blob([bytes], { type: 'model/stl' });
    const base = modified ? { name: 'Base - ' + (hardware === 'pcb' ? 'PCB M2.5' : 'NeoPixel Spokes') +
        '.stl', data: makeBase() } : standardBases[hardware];
    if (!base) throw new Error('Missing Standard STEP. Reload the page or download the diffuser only.');

    const notes = new TextEncoder().encode(`Linked Lamp | Parametric lamp designer
${hardware === 'pcb' ? '100 mm PCB with M2.5 standoffs' : '67 mm NeoPixel ring with slide-in ESP32 spokes'}

Print the two parts separately in millimetres at 100% scale.
Diffuser X × Y × Z   ${model.size.map(value => value.toFixed(2)).join(' × ')} mm
Assembled height     ${(design.height + LampDesign.mount.seat).toFixed(2)} mm
${model.adjustment > .05 ? 'Some steep details were softened to limit overhangs.\n' : ''}
1. Diffuser.stl
Leave the flat closed end on the bed and the open hexagon facing up.
Use translucent white filament. Start with a 0.4 mm nozzle, 0.15 mm
layers, a variable-width wall generator, two wall loops, 0.40 mm lines
and solid infill. Use regular layers with spiral vase mode off. The
first 1 mm is solid. Check that the walls and any lettering slice
continuously and the last 4 mm form one unbroken thin hexagonal wall.
Check bed size, overhangs and adhesion before committing to a full print.

2. ${base.name}
Use your usual base settings and place the flat floor on the bed.
Inspect the bridge over the USB-C opening. Use the build guide for
electronics and wiring. ${modified ? 'The four side faces carry your custom relief.' : 'Skip this print if you have this Standard base.'}

3. Fit
Let both parts cool and flip the shade over. Line up the flats with
the touch mark below the front of the design. Slide the opening over
the lip without forcing it. Nominal clearance per flat is 0.267 mm.
Printer tolerances vary. For a fit test, download the 4 mm test ring
under Fit and print settings and print it with the diffuser settings.

To edit this lamp again, extract Design.json and use Open design.
The file includes the lettering you entered.
`);
    return enclosureArchive(base, 'Diffuser.stl', bytes, notes, project);
}

// Build the worker from the same static functions already loaded by the page.
// The script contains no design data. Both CAD and user inputs are passed
// separately by structured clone, with no script or asset requests at export.
function printWorkerSource() {
    async function handlePrint({ data }) {
        self.LampDesign = createLampDesign();
        self.LampBase = createLampBase();
        self.standardBases = data.standardBases;
        self.designerBases = data.designerBases;
        try {
            self.postMessage({ blob: await printDesign(data.request) });
        } catch (error) {
            self.postMessage({ error: error.message });
        }
    }
    return [createLampDesign, createLampBase, enclosureArchive, printDesign, handlePrint,
        'self.onmessage = handlePrint;'].join('\n');
}
