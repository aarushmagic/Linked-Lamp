(() => {
    const $ = id => document.getElementById(id);
    const all = query => document.querySelectorAll(query);
    const { defaults, limits, presets, mount } = LampDesign;
    const hardwareParam = new URLSearchParams(location.hash.slice(1)).get('hw') ??
        new URLSearchParams(location.search).get('hw');
    const initialHardware = hardwareParam === 'neopixel' ? 'neopixel' : 'pcb';
    let state = LampDesign.project(initialHardware, defaults);
    const undo = [], redo = [], fields = {};
    let group, pending, activeView, saving = false;
    const base = typeof designerBases !== 'undefined';
    const preview = designerPreview($('preview'));
    if (!base) {
        $('notice').textContent = 'The base preview could not load. Reload the page to edit the base. The diffuser is still available.';
        $('finish').disabled = true;
        $('base-stl').disabled = true;
        all('[data-view]:not([data-view=diffuser])').forEach(button => button.disabled = true);
    }

    // Rasterize the bundled font once per edit, in the same coordinate
    // system used by the preview and the exported relief.
    let cachedMask, cachedText;
    function textMask(value) {
        const text = value.trim();
        if (!text) return null;
        if (cachedText === text) return cachedMask;
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        const font = 'bold 110px "DM Sans", sans-serif';
        ctx.font = font;
        const metrics = ctx.measureText(text);
        canvas.width = Math.ceil(metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight) + 6;
        canvas.height = Math.ceil(metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent) + 6;
        ctx.font = font;
        ctx.fillText(text, 3 + metrics.actualBoundingBoxLeft, 3 + metrics.actualBoundingBoxAscent);
        const { width, height } = canvas;
        const rgba = ctx.getImageData(0,0,width,height).data;
        const data = new Uint8Array(width*height);
        for (let i = 0; i < data.length; i++) data[i] = rgba[4*i+3];
        if (!data.some(Boolean)) throw new Error('The lettering could not be drawn. Try another character.');
        cachedText = text;
        cachedMask = { width, height, data, aspect: width/height };
        return cachedMask;
    }
    document.fonts.ready.then(() => {
        cachedText = null;
        shadeKey = null;
        if (state.design.text) refresh();
    });

    const pressed = (button, on) => button.setAttribute('aria-pressed', String(on));
    function view(id) {
        activeView = id;
        preview.setView(id);
        $('light').disabled = id === 'base';
        all('[data-view]').forEach(button => pressed(button, button.dataset.view === id));
        updateHeight();
    }
    function updateHeight() {
        const height = activeView === 'base' ? 34.242 : state.design.height + (activeView === 'assembly' ? mount.seat : 0);
        $('measure').textContent = height.toFixed(1) + ' mm tall';
    }
    function faceText() {
        view(base ? 'assembly' : 'diffuser');
        preview.front();
    }
    // Preserve the unchanged part while dragging a slider on the other.
    let shadeKey, baseKey, shadeModel, baseModel;
    function refresh() {
        if (pending) return;
        pending = requestAnimationFrame(() => {
            pending = null;
            const { design, hardware } = state;
            try {
                const { finish, baseCount, baseDepth, basePeak, ...shade } = design;
                const nextBase = [hardware,finish,baseCount,baseDepth,basePeak].join('/');
                const nextShade = JSON.stringify(shade);
                if (base && nextBase !== baseKey) {
                    baseModel = LampBase.mesh(hardware, design, true);
                    baseKey = nextBase;
                }
                if (nextShade !== shadeKey) {
                    shadeModel = LampDesign.mesh(design, textMask(design.text), true);
                    shadeKey = nextShade;
                }
                preview.update(shadeModel, baseModel);
                $('footprint').textContent = '≈ ' + shadeModel.size.map(v => +v.toFixed(1)).join(' × ') + ' mm';
                $('slope').hidden = shadeModel.adjustment < .05;
                $('symmetry').hidden = !(design.twist && !design.ribs && design.texture === 'Smooth' &&
                    (design.shape === 'Cylinder' || design.rounding === 100));
                updateHeight();
            } catch (error) {
                $('notice').textContent = error.message;
            }
        });
    }
    function render() {
        const { design, hardware } = state;
        $('back').href = 'designs.html#parametric&hw=' + hardware;
        $('mount').textContent = hardware === 'pcb' ? 'PCB base with M2.5 standoffs' : 'NeoPixel base with ESP32 spokes';
        $('undo').disabled = !undo.length;
        $('redo').disabled = !redo.length;
        $('hardware').value = hardware;
        $('finish').value = design.finish;
        const standard = design.finish === 'Standard';
        $('base-settings').hidden = standard;
        $('base-hint').textContent = standard ? 'Choose a profile above to add raised detail to the Standard base.'
            : 'Peak height moves the widest part up or down. Overall base height stays at 34.242 mm.';
        $('base-file').textContent = standard ? 'base (STEP)' : 'custom base (STL)';
        if (!saving) $('status').textContent = '';
        setBusy(saving);
        all('[data-shape]').forEach(button => pressed(button, button.dataset.shape === design.shape));
        all('[data-preset]').forEach(button => {
            const preset = { ...defaults, ...presets[button.dataset.preset] };
            pressed(button, Object.keys(preset).every(k => keepWithPreset(k) || preset[k] === design[k]));
        });
        $('texture').value = design.texture;
        if (!$('text').hasAttribute('aria-invalid') && $('text').value !== design.text) $('text').value = design.text;
        for (const [key, { field, range, input }] of Object.entries(fields)) {
            const value = design[key];
            range.value = value;
            const unit = limits[key][3];
            range.setAttribute('aria-valuetext', value + (unit ? ' ' + unit : ''));
            if (document.activeElement !== input) input.value = value;
            field.hidden = (key === 'sides' && design.shape !== 'Polygon') ||
                (key === 'ribDepth' && !design.ribs) || (key === 'turns' && !design.spirals) ||
                (key === 'waveDepth' && !design.waves) ||
                (key === 'baseCount' && design.finish === 'Smooth');
        }
        refresh();
    }

    function change(next, editing) {
        if (JSON.stringify(next) === JSON.stringify(state)) return;
        if (!editing || group !== editing) {
            undo.push(state);
            if (undo.length > 60) undo.shift();
        }
        group = editing;
        redo.length = 0;
        state = next;
        render();
    }
    function edit(patch, editing) {
        const editingBase = Object.keys(patch).some(key => key === 'finish' || key.startsWith('base'));
        if (editingBase && activeView === 'diffuser') showSide();
        if (!editingBase && activeView === 'base') view('assembly');
        change({ ...state, design: { ...state.design, ...patch } }, editing);
    }
    function clearInvalid() {
        $('text-error').textContent = '';
        $('text').removeAttribute('aria-invalid');
        document.querySelector('[data-tab=type]').classList.remove('invalid');
        setBusy(saving);
    }
    function restore(from, to) {
        if (!from.length) return;
        group = null;
        clearInvalid();
        to.push(state);
        state = from.pop();
        render();
    }
    $('undo').onclick = () => restore(undo,redo);
    $('redo').onclick = () => restore(redo,undo);
    $('reset').onclick = () => {
        clearInvalid();
        edit(defaults);
        render();
        view(base ? 'assembly' : 'diffuser');
    };
    document.addEventListener('keydown', event => {
        if (!(event.ctrlKey || event.metaKey) || event.target.matches('input')) return;
        if (event.key.toLowerCase() !== 'z') return;
        event.preventDefault();
        $(event.shiftKey ? 'redo' : 'undo').click();
    });

    function addField(section, key, label) {
        const [min, max, step, unit = ''] = limits[key];
        const field = document.createElement('div');
        field.className = 'field';
        field.innerHTML = `<div class="line"><label for="${key}">${label}</label>
            <span class="value"><input type="number" id="${key}-value" aria-label="${label} ${unit}"
                min="${min}" max="${max}" step="${step}" required>${unit}</span></div>
            <input type="range" id="${key}" min="${min}" max="${max}" step="${step}">
            <p class="field-error" role="status" hidden>Use ${min} to ${max} in steps of ${step}.</p>`;
        $(section).append(field);
        const range = $(key), input = $(key+'-value'), error = field.querySelector('p');
        fields[key] = { range, input, field };
        range.oninput = () => edit({ [key]: range.valueAsNumber }, range);
        range.onchange = range.onblur = range.onpointercancel = () => group = null;
        input.oninput = () => {
            const valid = LampDesign.validNumber(key, input.valueAsNumber);
            input.setAttribute('aria-invalid', !valid);
            error.hidden = valid;
            if (valid) edit({ [key]: input.valueAsNumber }, input);
        };
        input.onblur = () => {
            group = null;
            input.value = state.design[key];
            input.removeAttribute('aria-invalid');
            error.hidden = true;
        };
        input.onkeydown = event => { if (event.key === 'Enter') input.blur(); };
    }
    for (const [key, label] of Object.entries({
        sides: 'Number of sides', height: 'Height', diameter: 'Diameter', twist: 'Twist angle',
        curve: 'Waist / belly', rounding: 'Edge rounding'
    })) addField('dimensions',key,label);
    for (const [key, label] of Object.entries({
        ribs: 'Vertical ribs', ribDepth: 'Rib depth', spirals: 'Spiral bands', turns: 'Spiral turns',
        waves: 'Waves', waveDepth: 'Wave depth'
    })) addField('decorations',key,label);
    for (const [key, label] of Object.entries({
        letterSize: 'Text height', position: 'Height from base', relief: 'Raised depth'
    })) addField('lettering',key,label);
    for (const [key, label] of Object.entries({
        baseDepth: 'Relief depth', basePeak: 'Peak height', baseCount: 'Repeats per side'
    })) addField('base-settings',key,label);
    function keepWithPreset(key) {
        return ['text','letterSize','position','relief','finish','baseDepth','baseCount','basePeak'].includes(key);
    }
    LampDesign.textures.forEach(name => $('texture').add(new Option(name,name)));
    $('texture').onchange = event => edit({ texture: event.target.value });
    $('text').oninput = event => {
        const text = event.target.value;
        if (!/^[ -~]{0,10}$/.test(text)) {
            event.target.setAttribute('aria-invalid', 'true');
            document.querySelector('[data-tab=type]').classList.add('invalid');
            $('text-error').textContent = 'Use English letters, numbers or standard keyboard symbols.';
            setBusy(saving);
            return;
        }
        clearInvalid();
        edit({ text }, event.target);
    };
    $('text').onblur = () => group = null;
    $('front').onclick = faceText;
    function showSide() {
        if (base) {
            view('base');
            preview.side();
        }
    }
    $('side').onclick = showSide;
    LampDesign.finishes.forEach(name => $('finish').add(new Option(name,name)));
    $('finish').onchange = event => edit({ finish: event.target.value });
    all('[data-tab]').forEach(button => button.onclick = () => {
        all('[data-tab]').forEach(item => {
            pressed(item, item === button);
            $(item.dataset.tab).hidden = item !== button;
        });
        if (button.dataset.tab === 'type') faceText();
        else if (button.dataset.tab === 'pedestal') showSide();
        else if (activeView === 'base') view('assembly');
    });
    $('hardware').onchange = event => change({ ...state, hardware: event.target.value });
    all('[data-shape]').forEach(button => button.onclick = () => edit({ shape: button.dataset.shape }));
    all('[data-view]').forEach(button => button.onclick = () => view(button.dataset.view));
    $('light').onclick = () => {
        const on = $('light').getAttribute('aria-pressed') !== 'true';
        pressed($('light'),on);
        $('light').querySelector('span').textContent = on ? 'Light on' : 'Light off';
        preview.light(on);
    };
    $('plus').onclick = () => preview.zoom(1.2);
    $('minus').onclick = () => preview.zoom(1/1.2);
    $('home').onclick = preview.reset;
    for (const [name, settings] of Object.entries(presets)) {
        const button = document.createElement('button');
        button.dataset.preset = name;
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 172;
        canvas.setAttribute('aria-hidden','true');
        button.append(canvas,name);
        $('presets').append(button);
        const preset = { ...defaults, ...settings };
        button.onclick = () => {
            const next = { ...preset };
            for (const key of Object.keys(next)) if (keepWithPreset(key)) next[key] = state.design[key];
            edit(next);
            view(base ? 'assembly' : 'diffuser');
        };
        requestAnimationFrame(() => lampRenderer(canvas)(LampDesign.mesh(preset,null,true),
            { yaw: Math.PI+.35, pitch:.3, zoom:1, view:'assembly', lit:true, base:base ? LampBase.mesh('pcb',defaults) : null, miniature:true }));
    }

    $('open').onclick = () => $('file').click();
    $('file').onchange = async event => {
        const file = event.target.files[0];
        if (!file) return;
        event.target.value = '';
        try {
            if (file.size > 8192) throw new Error();
            const next = LampDesign.readProject(await file.text());
            clearInvalid();
            change(next);
            render();
            view(base ? 'assembly' : 'diffuser');
            $('notice').textContent = '';
        } catch {
            $('notice').textContent = 'Could not open this file. Extract Design.json from a lamp designer ZIP and try again.';
        }
    };

    function setBusy(busy) {
        saving = busy;
        const invalid = $('text').hasAttribute('aria-invalid');
        $('zip').disabled = busy || invalid || (!base && state.design.finish !== 'Standard');
        $('stl').disabled = busy || invalid;
        $('base-stl').disabled = busy || !base;
        $('ring').disabled = busy;
    }
    async function build(request) {
        if (!window.Worker || !base) return printDesign(request);
        let url, worker, result;
        try {
            url = URL.createObjectURL(new Blob([printWorkerSource()], { type: 'text/javascript' }));
            worker = new Worker(url);
            result = await new Promise((resolve, reject) => {
                worker.onmessage = event => resolve(event.data);
                worker.onerror = worker.onmessageerror = reject;
                worker.postMessage({ request, standardBases, designerBases });
            });
        } catch {
            // Some browsers disable local workers. Keep exports fully local.
            return printDesign(request);
        } finally {
            worker?.terminate();
            if (url) URL.revokeObjectURL(url);
        }
        if (result.error) throw new Error(result.error);
        return result.blob;
    }
    function save(blob, filename) {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = filename;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href),60000);
        $('status').textContent = filename + ' is ready. Check your browser’s downloads.';
    }
    async function download(standalone, baseOnly = false) {
        if (saving) return;
        const project = state;
        setBusy(true);
        $('status').textContent = 'Building and checking the print mesh…';
        try {
            await new Promise(resolve => setTimeout(resolve,30));
            const blob = await build({ project, mask: baseOnly ? null : textMask(project.design.text), standalone, baseOnly });
            save(blob, 'linked-lamp-' + (baseOnly ? 'base-' + project.hardware + '.stl'
                : standalone ? 'diffuser.stl' : 'custom-' + project.hardware + '.zip'));
        } catch (error) {
            $('status').textContent = error.message || 'Could not build the file. Free some memory or try the STL only.';
        } finally {
            setBusy(false);
        }
    }
    $('zip').onclick = () => download(false);
    $('stl').onclick = () => download(true);
    $('base-stl').onclick = () => download(false,true);
    $('ring').onclick = () => save(new Blob([LampDesign.fitRing()], { type: 'model/stl' }), 'linked-lamp-fit-ring.stl');
    view(base ? 'assembly' : 'diffuser');
    render();
})();
