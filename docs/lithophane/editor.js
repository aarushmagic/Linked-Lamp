(() => {
    const byId = id => document.getElementById(id);
    const crop = byId('crop'), files = byId('files'), hardware = byId('hardware');
    const editor = document.querySelector('.editor'), library = byId('library');
    const preview = lampPreview(byId('preview'), select);
    const photos = [], faces = Array(7).fill(null);
    const controls = ['zoom', 'brightness', 'contrast', 'intensity'];
    let active = 0, loading = false, saving = false, drag;

    function updateHardware() {
        byId('back').href = 'designs.html?hw=' + hardware.value + '#lithophane';
    }
    hardware.value = new URLSearchParams(location.search).get('hw') === 'neopixel' ? 'neopixel' : 'pcb';
    hardware.onchange = updateHardware;
    updateHardware();

    const settings = byId('diffuser-settings');
    for (const [name, value] of diffuserSettings) {
        const row = settings.insertRow();
        const label = document.createElement('th');
        label.scope = 'row';
        label.textContent = name;
        row.append(label);
        row.insertCell().textContent = value;
    }

    function blank(image) {
        return { image, zoom: 100, x: 0, y: 0, turns: 0, brightness: 0, contrast: 0,
            intensity: .8, outside: false };
    }

    // Store only the crop pixels needed for printing, always viewed from
    // outside. Changing the relief side never reflects text or faces.
    function develop(face, top) {
        const size = top ? Lithophane.topSize : Lithophane.wallSize;
        const height = top ? 480 : 400, width = Math.round(height * size[0] / size[1]);
        const source = face.image, rotated = face.turns % 2;
        const w = rotated ? source.height : source.width, h = rotated ? source.width : source.height;
        const scale = Math.max(width/w, height/h) * face.zoom/100;
        const bound = (position, ratio) => {
            const limit = Math.abs(ratio - 1) / 2;
            return Math.max(-limit, Math.min(limit, position));
        };
        face.x = bound(face.x, w*scale/width);
        face.y = bound(face.y, h*scale/height);
        const surface = document.createElement('canvas');
        surface.width = width;
        surface.height = height;
        const ctx = surface.getContext('2d', { willReadFrequently: true });
        ctx.fillStyle = 'white';
        ctx.fillRect(0,0,width,height);
        ctx.translate(width*(.5+face.x), height*(.5+face.y));
        ctx.rotate(face.turns * Math.PI/2);
        ctx.scale(scale, scale);
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(source, -source.width/2, -source.height/2);
        const picture = ctx.getImageData(0,0,width,height);
        const rgb = picture.data, pixels = new Uint8ClampedArray(width*height);
        const contrast = Math.pow(3, face.contrast/100);
        for (let p = 0; p < pixels.length; p++) {
            const i = 4*p;
            const gray = .2126*rgb[i] + .7152*rgb[i+1] + .0722*rgb[i+2];
            pixels[p] = (gray - 127.5)*contrast + 127.5 + face.brightness*2.55;
            rgb[i] = rgb[i+1] = rgb[i+2] = pixels[p];
        }
        face.photo = { width, height, pixels };
        ctx.putImageData(picture, 0, 0);
        face.surface = surface;
    }

    function example() {
        const image = landscape();
        return Array.from({ length: 7 }, (_, i) => {
            if (i === 6) return null;
            const face = blank(image);
            face.x = [0, -1, 1][i % 3];
            develop(face, false);
            return face;
        });
    }

    function faceName(i) { return i === 6 ? 'Top' : 'Wall ' + (i+1); }
    const buttons = faces.map((_, i) => {
        const button = document.createElement('button');
        // Seen from above, wall 1 faces the viewer and wall 2 is to its right.
        button.innerHTML = `
            <canvas></canvas>
            <svg viewBox="0 0 48 44" aria-hidden="true">
                <path d="M2 22 13 3h22l11 19-11 19H13Z"/>
                ${i < 6 ? `<path d="M13 41h22" transform="rotate(${-60*i} 24 22)"/>` : ''}
            </svg>
            <span>${i === 6 ? 'Top' : i+1}</span>`;
        button.onclick = () => select(i);
        byId('faces').append(button);
        return button;
    });

    function copy(source, destination) {
        destination.width = source.width;
        destination.height = source.height;
        destination.getContext('2d').drawImage(source, 0, 0);
    }

    function updateCrop(i, changed = false) {
        const face = faces[i], thumb = buttons[i].firstElementChild;
        thumb.hidden = !face;
        if (face) {
            if (changed || !face.surface) develop(face, i === 6);
            copy(face.surface, thumb);
            if (active === i) {
                copy(face.surface, crop);
                crop.classList.toggle('hex', i === 6);
            }
        } else {
            thumb.width = 0;
            if (active === i) crop.width = 0;
        }
    }

    function select(index) {
        active = index;
        drag = null;
        preview.focus(index);
        updateEditor();
    }

    function updateControls() {
        const face = faces[active];
        if (!face) return;
        byId('placement').hidden = active === 6;
        byId('locked').hidden = active !== 6;
        byId('inside').setAttribute('aria-pressed', !face.outside);
        byId('outside').setAttribute('aria-pressed', face.outside);
        for (const name of controls) {
            const value = name === 'intensity' ? Math.round(face.intensity * 100) : face[name];
            byId(name).value = value;
            document.querySelector('output[for="' + name + '"]').textContent =
                value + (name === 'zoom' || name === 'intensity' ? '%' : '');
        }
        byId('thickness').textContent = 'Photo thickness from 0.80 to ' +
            (.8 + 2.2*face.intensity).toFixed(2) + ' mm';
    }

    function updateDownload() {
        byId('download').disabled = !faces.some(Boolean) || saving || loading;
        byId('download').lastChild.textContent = saving ? 'Building ZIP…' : 'Download ZIP';
    }

    function updateEditor() {
        const current = faces[active];
        byId('count').textContent = photos.length + ' / 7';
        byId('start').hidden = byId('example').hidden = !!photos.length;
        byId('add').hidden = !photos.length || photos.length === 7;
        byId('preview-name').textContent = photos.length ? '3D preview' : 'Example lamp';
        byId('face-name').textContent = faceName(active);
        byId('top-tip').hidden = active !== 6;
        byId('clear').hidden = byId('adjust').hidden = !current;
        byId('hint').textContent = photos.length ? 'Choose a photo above to use on this face. You can reuse photos.' :
            'Choose a face for your first photo. The rest fill empty faces in order.';
        buttons.forEach((button, i) => {
            button.setAttribute('aria-pressed', i === active);
            button.setAttribute('aria-label', faceName(i) + (faces[i] ? ', photo ' +
                (photos.indexOf(faces[i].image)+1) : ', empty'));
            updateCrop(i);
        });
        library.querySelectorAll('.thumb').forEach((thumb, i) => {
            thumb.setAttribute('aria-pressed', current?.image === photos[i]);
        });
        updateControls();
        updateDownload();
        preview.update(photos.length ? faces : example());
    }

    function change(recrop = true) {
        if (recrop) updateCrop(active, true);
        updateControls();
        preview.update(faces, active);
    }

    function updateLibrary() {
        library.replaceChildren();
        photos.forEach((image, i) => {
            const tile = document.createElement('div');
            const thumb = document.createElement('button'), remove = document.createElement('button');
            thumb.className = 'thumb';
            thumb.setAttribute('aria-label', 'Use photo ' + (i+1));
            const small = document.createElement('canvas');
            const ratio = 140/Math.max(image.width, image.height);
            small.width = Math.max(1, Math.round(image.width * ratio));
            small.height = Math.max(1, Math.round(image.height * ratio));
            small.getContext('2d').drawImage(image,0,0,small.width,small.height);
            thumb.append(small);
            thumb.onclick = () => {
                if (faces[active]?.image === image) return;
                faces[active] = blank(image);
                preview.focus(active);
                updateEditor();
            };
            remove.className = 'remove';
            remove.textContent = '×';
            remove.title = 'Remove photo ' + (i+1) + ' from all faces';
            remove.setAttribute('aria-label', remove.title);
            remove.onclick = () => {
                faces.forEach((face, j) => { if (face?.image === image) faces[j] = null; });
                photos.splice(i,1);
                image.width = 0;
                byId('message').textContent = '';
                updateLibrary();
            };
            tile.append(thumb, remove);
            library.append(tile);
        });
        updateEditor();
    }

    async function decode(file) {
        if (!['image/jpeg','image/png','image/webp'].includes(file.type)) throw new Error('Unsupported type');
        const image = await createImageBitmap(file);
        try {
            const scale = Math.min(1, 2048 / Math.max(image.width, image.height));
            const source = document.createElement('canvas');
            source.width = Math.max(1, Math.round(image.width * scale));
            source.height = Math.max(1, Math.round(image.height * scale));
            const context = source.getContext('2d');
            context.imageSmoothingQuality = 'high';
            context.drawImage(image, 0, 0, source.width, source.height);
            return source;
        } finally {
            image.close();
        }
    }

    async function addPhotos(list) {
        if (loading || !list.length) return;
        loading = true;
        updateDownload();
        editor.inert = true;
        const message = byId('message');
        const first = active;
        let skipped = false, full = false, firstPlaced;
        try {
            for (const file of list) {
                if (photos.length === 7) { full = true; break; }
                message.textContent = 'Reading photos on this device…';
                let image;
                try { image = await decode(file); }
                catch { skipped = true; continue; }
                photos.push(image);
                for (let j = 0; j < 7; j++) {
                    const index = (first+j) % 7;
                    if (faces[index]) continue;
                    faces[index] = blank(image);
                    firstPlaced ??= index;
                    break;
                }
            }
        } finally {
            message.textContent = [
                full ? 'Seven photos maximum. Remove a photo to add another.' : '',
                skipped ? 'Some files could not be read. Choose JPG, PNG or WebP images.' : ''
            ].filter(Boolean).join(' ');
            loading = editor.inert = false;
            if (firstPlaced !== undefined) {
                active = firstPlaced;
                preview.focus(active);
            }
            updateLibrary();
        }
    }

    byId('drop').onclick = byId('add').onclick = () => files.click();
    files.onchange = () => {
        const selected = Array.from(files.files);
        files.value = '';
        addPhotos(selected);
    };
    document.ondragover = event => {
        event.preventDefault();
        editor.classList.add('over');
    };
    document.ondragleave = event => { if (!event.relatedTarget) editor.classList.remove('over'); };
    document.ondrop = event => {
        event.preventDefault();
        editor.classList.remove('over');
        addPhotos(Array.from(event.dataTransfer.files));
    };
    byId('example').onclick = () => {
        const sample = example();
        photos.push(sample[0].image);
        faces.splice(0,7,...sample);
        active = 0;
        preview.focus(active);
        updateLibrary();
    };
    byId('clear').onclick = () => { faces[active] = null; updateEditor(); };
    byId('reset').onclick = () => { faces[active] = blank(faces[active].image); change(); };
    byId('rotate').onclick = () => {
        const face = faces[active];
        face.turns = (face.turns + 1) % 4;
        face.x = face.y = 0;
        change();
    };
    for (const id of ['inside','outside']) {
        byId(id).onclick = () => {
            faces[active].outside = active !== 6 && id === 'outside';
            change(false);
        };
    }
    for (const name of controls) {
        byId(name).oninput = event => {
            faces[active][name] = Number(event.target.value) / (name === 'intensity' ? 100 : 1);
            change(name !== 'intensity');
        };
    }
    crop.onpointerdown = event => {
        if (!event.isPrimary || event.button !== 0) return;
        crop.setPointerCapture(event.pointerId);
        drag = { x: event.clientX, y: event.clientY, left: faces[active].x, top: faces[active].y };
    };
    crop.onpointermove = event => {
        if (!drag || !crop.hasPointerCapture(event.pointerId)) return;
        faces[active].x = drag.left + (event.clientX - drag.x)/crop.clientWidth;
        faces[active].y = drag.top + (event.clientY - drag.y)/crop.clientHeight;
        change();
    };
    crop.onlostpointercapture = () => drag = null;
    crop.onkeydown = event => {
        const face = faces[active];
        switch (event.key) {
            case 'ArrowLeft': face.x -= .02; break;
            case 'ArrowRight': face.x += .02; break;
            case 'ArrowUp': face.y -= .02; break;
            case 'ArrowDown': face.y += .02; break;
            default: return;
        }
        event.preventDefault();
        change();
    };
    byId('light').onclick = event => {
        const button = event.currentTarget;
        const on = button.getAttribute('aria-pressed') !== 'true';
        button.setAttribute('aria-pressed', on);
        button.querySelector('span').textContent = on ? 'Light on' : 'Light off';
        preview.light(on);
    };

    byId('download').onclick = async () => {
        saving = true;
        updateDownload();
        const status = byId('save-status');
        status.textContent = '';
        const variant = hardware.value;
        const snapshot = faces.map(face => face && { photo: face.photo, intensity: face.intensity, outside: face.outside });
        try {
            await new Promise(resolve => setTimeout(resolve, 30));
            const blob = await lampArchive(standardBases[variant], Lithophane.stl(snapshot));
            const link = document.createElement('a');
            link.download = 'linked-lamp-lithophane-' + variant + '.zip';
            link.href = URL.createObjectURL(blob);
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 60000);
        } catch {
            status.textContent = 'Could not build the ZIP on this device. Free some memory or try another browser.';
        } finally {
            saving = false;
            updateDownload();
        }
    };
    updateEditor();
})();
