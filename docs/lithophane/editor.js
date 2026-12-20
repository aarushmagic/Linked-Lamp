(() => {
    const byId = id => document.getElementById(id);
    const crop = byId('crop'), files = byId('files'), hardware = byId('hardware');
    const editor = document.querySelector('.editor'), library = byId('library');
    const preview = lampPreview(byId('preview'), select);
    const photos = [], individual = Array(7).fill(null);
    const walls = byId('walls'), rotation = byId('rotation'), seam = byId('seam');
    const controls = ['zoom', 'brightness', 'contrast', 'intensity'];
    let active = 0, loading = false, saving = false, drag;
    let panoramic = false, panorama, stripDrag, moved;

    // The top and library are common to both layouts. Editing a panorama
    // never overwrites the six individual crops.
    const wrapping = () => panoramic && active < 6;
    const current = () => wrapping() ? panorama : individual[active];
    function assign(face) {
        if (wrapping()) panorama = face;
        else individual[active] = face;
    }
    function layout(wrap = panorama) {
        if (!panoramic) return individual;
        const panels = wrap ? wrap.panels.map(photo => ({
            photo, wrap: true, image: wrap.image, intensity: wrap.intensity, outside: wrap.outside
        })) : Array(6).fill(null);
        return [...panels, individual[6]];
    }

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
            intensity: .8, outside: false, rotation: 0, blend: false };
    }

    // Store only the crop pixels needed for printing, always viewed from
    // outside. Changing the relief side never reflects text or faces.
    function develop(face, top, wrap = false) {
        const size = top ? Lithophane.topSize : Lithophane.wallSize;
        const normalHeight = top ? 480 : 400;
        const [width, height] = wrap ? Panorama.frame(Lithophane.wrapSize, face.blend) :
            [Math.round(normalHeight * size[0] / size[1]), normalHeight];
        const source = face.image, rotated = face.turns % 2;
        const w = rotated ? source.height : source.width, h = rotated ? source.width : source.height;
        // At 100% include both ends of a timeline or letter, even when
        // the photo is wider than the lamp. Only zoom in from there.
        const scale = (wrap ? width/w : Math.max(width/w, height/h)) * face.zoom/100;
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
        const rgb = ctx.getImageData(0,0,width,height).data, pixels = new Uint8ClampedArray(width*height);
        const contrast = Math.pow(3, face.contrast/100);
        for (let p = 0; p < pixels.length; p++) {
            const i = 4*p;
            const gray = .2126*rgb[i] + .7152*rgb[i+1] + .0722*rgb[i+2];
            pixels[p] = (gray - 127.5)*contrast + 127.5 + face.brightness*2.55;
        }
        const photo = { width, height, pixels };
        if (wrap) {
            face.isWide = w / h > width / height + .01;
            face.strip = Panorama.loop(photo);
            face.cropSpan = 6 * width / face.strip.width;
            face.panels = Panorama.panels(face.strip, face.rotation);
        } else face.photo = photo;
    }

    function example() {
        const image = landscape(panoramic);
        if (panoramic) {
            const sample = blank(image);
            develop(sample, false, true);
            return sample;
        }
        return Array.from({ length: 7 }, (_, i) => {
            if (i === 6) return null;
            const face = blank(image);
            face.x = [0, -1, 1][i % 3];
            develop(face, false);
            return face;
        });
    }

    function faceName(i) { return i === 6 ? 'Top' : 'Wall ' + (i+1); }
    const buttons = individual.map((_, i) => {
        const button = document.createElement('button');
        // Seen from above, wall 1 faces the viewer and wall 2 is to its right.
        button.innerHTML = `
            <canvas></canvas>
            <svg viewBox="0 0 48 44" aria-hidden="true">
                <path d="M2 22 13 3h22l11 19-11 19H13Z"/>
                ${i < 6 ? `<path d="M13 41h22" transform="rotate(${-60*i} 24 22)"/>` : ''}
            </svg>
            <span>${i === 6 ? 'Top' : i+1}</span>`;
        button.onclick = event => {
            if (i < 6 && moved && event.detail) return;
            select(i);
        };
        (i < 6 ? walls : byId('faces')).append(button);
        return button;
    });

    for (let i = 0; i < 6; i++) {
        const button = document.createElement('button');
        button.textContent = (i+1) + '–' + ((i+1)%6+1);
        button.setAttribute('aria-label', 'View corner between walls ' + (i+1) + ' and ' + ((i+1)%6+1));
        button.onclick = () => preview.focus(i + .5);
        byId('corners').append(button);
    }

    function updateCrop(face, i) {
        const thumb = buttons[i].firstElementChild;
        thumb.hidden = !face;
        if (face) {
            if (!face.photo) develop(face, i === 6);
            const { width, height, pixels } = face.photo;
            thumb.width = width;
            thumb.height = height;
            const context = thumb.getContext('2d');
            const picture = context.createImageData(width, height);
            for (let p = 0; p < pixels.length; p++) {
                const j = 4*p;
                picture.data[j] = picture.data[j+1] = picture.data[j+2] = pixels[p];
                picture.data[j+3] = 255;
            }
            context.putImageData(picture, 0, 0);
            if (active === i) {
                crop.width = width;
                crop.height = height;
                crop.getContext('2d').drawImage(thumb, 0, 0);
                crop.classList.toggle('hex', i === 6);
            }
        } else {
            thumb.width = 0;
            if (active === i) crop.width = 0;
        }
    }

    function select(index) {
        if (loading) return;
        active = index;
        drag = null;
        preview.focus(index);
        updateEditor();
    }

    function updateControls() {
        const face = current();
        byId('wrap-controls').hidden = !wrapping() || !face;
        byId('seam-marker').hidden = !panoramic || !panorama;
        if (panoramic && panorama) {
            const angle = panorama.rotation;
            rotation.value = angle;
            document.querySelector('output[for="rotation"]').textContent = angle + '°';
            byId('seam-marker').style.left = angle / 360 * 100 + '%';
            byId('free-seam').textContent = 'On wall ' + (Math.floor(angle % 360 / 60) + 1);
            seam.value = angle % 60 ? '' : angle % 360;
            rotation.setAttribute('aria-valuetext', angle + '°, seam ' + seam.selectedOptions[0].textContent.toLowerCase());
            byId('blend').checked = panorama.blend;
        }
        if (!face) return;
        byId('crop-tip').textContent = wrapping() ? faceName(active) + ' · Drag to crop' : 'Drag to position';
        byId('reset').textContent = wrapping() ? 'Reset wrap' : 'Reset';
        byId('zoom').min = wrapping() ? 100 : 20;
        byId('width-tip').hidden = !wrapping() || !face.isWide;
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
        const ready = panoramic ? panorama || individual[6] : individual.some(Boolean);
        byId('download').disabled = !ready || saving || loading;
        byId('download').lastChild.textContent = saving ? 'Building ZIP…' : 'Download ZIP';
    }

    function updateEditor() {
        if (panoramic && panorama && !panorama.panels) develop(panorama, false, true);
        const faces = layout();
        const face = current();
        files.multiple = !panoramic;
        byId('individual').setAttribute('aria-pressed', !panoramic);
        byId('panorama').setAttribute('aria-pressed', panoramic);
        byId('panorama-tip').hidden = !panoramic || !!panorama;
        byId('choose-label').textContent = !panoramic ? 'Choose photos' : wrapping() ? 'Choose panorama' : 'Choose top photo';
        byId('add').textContent = !panoramic ? '+ Add photos' : wrapping() ? '+ Add panorama' : '+ Add photo';
        library.setAttribute('aria-label', wrapping() ? 'Choose a panorama' : 'Choose a photo for the selected face');
        byId('corners').hidden = !panoramic || (!panorama && !!photos.length);
        walls.classList.toggle('strip', panoramic && !!panorama);
        byId('count').textContent = photos.length + ' / 7';
        byId('start').hidden = byId('example').hidden = !!photos.length;
        byId('add').hidden = !photos.length || photos.length === 7;
        byId('preview-name').textContent = photos.length ? '3D preview' : 'Example lamp';
        byId('face-name').textContent = faceName(active);
        byId('top-tip').hidden = active !== 6;
        byId('clear').hidden = byId('adjust').hidden = !face;
        byId('clear').textContent = wrapping() ? 'Clear panorama' : 'Clear face';
        let hint = photos.length ? 'Choose a photo above to use on this face. You can reuse photos.' :
            'Choose a face for your first photo. The rest fill empty faces in order.';
        if (panoramic) {
            if (!wrapping()) hint = 'Choose a photo for the top. Wall settings stay the same.';
            else if (panorama) hint = 'Drag the strip to rotate. The marker shows where the ends meet. Edits apply to all six walls.';
            else hint = 'Select any wall for the panorama or choose Top for a separate photo.';
        }
        byId('hint').textContent = hint;
        buttons.forEach((button, i) => {
            button.setAttribute('aria-pressed', i === active);
            button.setAttribute('aria-label', faceName(i) + (faces[i] ? ', photo ' +
                (photos.indexOf(faces[i].image)+1) : ', empty'));
            updateCrop(faces[i], i);
        });
        library.querySelectorAll('.thumb').forEach((thumb, i) => {
            thumb.setAttribute('aria-pressed', face?.image === photos[i]);
        });
        updateControls();
        updateDownload();
        if (photos.length) preview.update(faces);
        else {
            const sample = example();
            preview.update(panoramic ? layout(sample) : sample);
        }
    }

    function change(kind = 'crop') {
        if (kind === 'crop') develop(current(), active === 6, wrapping());
        if (kind === 'rotation') panorama.panels = Panorama.panels(panorama.strip, panorama.rotation);
        const faces = layout();
        if (kind !== 'relief') {
            if (wrapping()) {
                for (let i = 0; i < 6; i++) updateCrop(faces[i], i);
            } else updateCrop(faces[active], active);
        }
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
            // Crop before downsampling so a long strip still has a sharp thumbnail.
            const side = Math.min(image.width, image.height);
            small.width = small.height = 140;
            small.getContext('2d').drawImage(image, (image.width-side)/2, (image.height-side)/2, side, side, 0, 0, 140, 140);
            thumb.append(small);
            thumb.onclick = () => {
                if (current()?.image === image) return;
                assign(blank(image));
                preview.focus(active);
                updateEditor();
            };
            remove.className = 'remove';
            remove.textContent = '×';
            remove.title = 'Remove photo ' + (i+1) + ' from both layouts';
            remove.setAttribute('aria-label', remove.title);
            remove.onclick = () => {
                individual.forEach((face, j) => { if (face?.image === image) individual[j] = null; });
                if (panorama?.image === image) panorama = null;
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
                if (panoramic && firstPlaced !== undefined) break;
                if (photos.length === 7) { full = true; break; }
                message.textContent = 'Reading photos on this device…';
                let image;
                try { image = await decode(file); }
                catch { skipped = true; continue; }
                photos.push(image);
                if (panoramic) {
                    assign(blank(image));
                    firstPlaced = first;
                    continue;
                }
                for (let j = 0; j < 7; j++) {
                    const index = (first+j) % 7;
                    if (individual[index]) continue;
                    individual[index] = blank(image);
                    firstPlaced ??= index;
                    break;
                }
            }
        } finally {
            message.textContent = [
                full ? 'Seven photos maximum. Remove a photo to add another.' : '',
                panoramic && list.length > 1 && firstPlaced !== undefined ? 'Used the first readable photo. Add one image at a time in Panorama.' : '',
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
    function switchLayout(next) {
        if (panoramic === next) return;
        stripDrag = null;
        panoramic = next;
        if (active === 6) active = 0;
        // Only seed an unused layout. Clearing a panorama sets it to null.
        if (panoramic && panorama === undefined) {
            const source = individual[active] || individual.slice(0, 6).find(Boolean);
            if (source) panorama = blank(source.image);
        }
        byId('message').textContent = '';
        select(active);
    }
    byId('individual').onclick = () => switchLayout(false);
    byId('panorama').onclick = () => switchLayout(true);
    byId('example').onclick = () => {
        const sample = example();
        if (panoramic) panorama = sample;
        else individual.splice(0,7,...sample);
        photos.push(panoramic ? sample.image : sample[0].image);
        active = 0;
        preview.focus(active);
        updateLibrary();
    };
    byId('clear').onclick = () => { assign(null); updateEditor(); };
    byId('reset').onclick = () => { assign(blank(current().image)); change(); };
    byId('rotate').onclick = () => {
        const face = current();
        face.turns = (face.turns + 1) % 4;
        face.x = face.y = 0;
        change();
    };
    for (const id of ['inside','outside']) {
        byId(id).onclick = () => {
            current().outside = active !== 6 && id === 'outside';
            change('relief');
        };
    }
    for (const name of controls) {
        byId(name).oninput = event => {
            current()[name] = Number(event.target.value) / (name === 'intensity' ? 100 : 1);
            change(name === 'intensity' ? 'relief' : 'crop');
        };
    }

    function rotatePanorama(degrees) {
        panorama.rotation = degrees;
        change('rotation');
    }
    rotation.oninput = () => rotatePanorama(Number(rotation.value));
    seam.onchange = () => {
        rotatePanorama(Number(seam.value));
        preview.focus(panorama.rotation / 60 - .5);
    };
    byId('view-seam').onclick = () => {
        preview.focus(panorama.rotation / 60 - .5);
        if (matchMedia('(max-width: 800px)').matches) byId('lamp').scrollIntoView({ block: 'start' });
    };
    byId('blend').onchange = event => {
        panorama.blend = event.target.checked;
        change();
    };
    walls.onpointerdown = event => {
        if (!event.isPrimary || event.button !== 0) return;
        moved = false;
        if (!panoramic || !panorama) return;
        const target = event.target.closest('button');
        if (!target) return;
        target.setPointerCapture(event.pointerId);
        stripDrag = { x: event.clientX, angle: panorama.rotation, index: buttons.indexOf(target) };
    };
    walls.onpointermove = event => {
        if (!stripDrag || !event.isPrimary) return;
        const dx = event.clientX - stripDrag.x;
        if (Math.abs(dx) < 4 && !moved) return;
        if (!moved && !wrapping()) select(stripDrag.index);
        moved = true;
        const angle = stripDrag.angle + Math.round(dx * 360 / walls.clientWidth);
        rotatePanorama((angle % 360 + 360) % 360);
    };
    walls.onlostpointercapture = () => stripDrag = null;

    // The crop canvas displays one wall, while the stored horizontal
    // translation is a fraction of the entire source crop.
    const cropSpan = () => wrapping() ? panorama.cropSpan : 1;
    crop.onpointerdown = event => {
        if (!event.isPrimary || event.button !== 0) return;
        crop.setPointerCapture(event.pointerId);
        drag = { x: event.clientX, y: event.clientY, left: current().x, top: current().y };
    };
    crop.onpointermove = event => {
        if (!drag || !crop.hasPointerCapture(event.pointerId)) return;
        current().x = drag.left + (event.clientX - drag.x)/crop.clientWidth/cropSpan();
        current().y = drag.top + (event.clientY - drag.y)/crop.clientHeight;
        change();
    };
    crop.onlostpointercapture = () => drag = null;
    crop.onkeydown = event => {
        const face = current();
        switch (event.key) {
            case 'ArrowLeft': face.x -= .02 / cropSpan(); break;
            case 'ArrowRight': face.x += .02 / cropSpan(); break;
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
        const snapshot = layout().map(face => face && {
            photo: face.photo, wrap: face.wrap, intensity: face.intensity, outside: face.outside
        });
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
