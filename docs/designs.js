// Heights are in millimetres. Angles and colors match the assembled STEP previews.
const categories = [
    {
        name: 'Simple Geometry', keywords: 'geometric shapes minimal modern abstract',
        items: [
            { name: 'Standard', height: 108.44, color: '#29628c', easy: true, keywords: 'classic basic plain original',
                description: 'The original straight-sided hexagon with a recessed logo.' },
            { name: 'Crystal', height: 129.24, color: '#514f93', keywords: 'kite gemstone angular',
                description: 'A compact shade with sharply cut diamond facets.' },
            { name: 'Crystal II', height: 141.24, color: '#5848a3', easy: true, keywords: 'kite 2 diamond gemstone angular',
                description: 'Broad crystal facets taper to a flat crown.' },
            { name: 'Twist', height: 125.24, color: '#b55c16', easy: true, keywords: 'twisted spiral helix',
                description: 'Six smooth faces turn 34° from base to top.' },
            { name: 'Infinity', height: 180.24, color: '#2c5e9e', easy: true, keywords: 'spiral helix hourglass',
                description: 'A tall, twisting shade with a narrow waist.' },
            { name: 'Fanfold', height: 107.24, color: '#a45522', easy: true, keywords: 'folded accordion origami',
                description: 'Thirty pleats fan out from a hexagonal base.' },
            { name: 'Stack', height: 81.24, color: '#007776', easy: true, keywords: 'stackable modular connector',
                description: 'The included hex collar keeps stacked lamps aligned.' },
            { name: 'Relay', height: 78.04, color: '#19705e', keywords: 'stackable modular interlocking',
                description: 'Raised hex rings slot into the base of the next lamp.' }
        ]
    },
    {
        name: 'Flames', keywords: 'flame teardrop droplet twist spiral sculptural tapered round',
        items: [
            { name: 'Silk', height: 211.24, color: '#70452e', angle: 262, elevation: 7,
                keywords: 'smooth swirl flowing',
                description: 'Three smooth folds spiral up to a narrow, flat tip.' },
            { name: 'Wicker', height: 211.24, color: '#71462c', angle: 262, elevation: 7,
                keywords: 'woven basket weave lattice mesh textured',
                description: 'Small raised diamonds wrap around a twisting shade.' },
            { name: 'Reed', height: 211.24, color: '#684029', angle: 262, elevation: 7,
                keywords: 'fluted pleated fins ribbed vertical',
                description: 'Forty-two slim ribs follow a gentle curve from base to tip.' },
            { name: 'Gale', height: 211.24, color: '#633c27', angle: 262, elevation: 7,
                keywords: 'fluted pleated fins ribbed asymmetric wave',
                description: 'Thirty-six ribs sweep sideways around a windswept fold.' }
        ]
    },
    {
        name: 'Love', keywords: 'romance romantic valentines couple anniversary affection',
        items: [
            { name: 'Hug', height: 103.24, color: '#c85434', angle: 210, easy: true, keywords: 'embrace cuddle',
                description: 'Two curved arms wrap around a rounded shade.' },
            { name: 'Heartbeat', height: 107.24, color: '#aa193f', angle: 230, easy: true, keywords: 'ecg rhythm',
                description: 'A pulse line runs around the base below a beveled shade.' },
            { name: 'Heart', height: 134.24, color: '#ad355c', angle: 196, easy: true,
                description: 'A hexagonal shade opens into a heart at the top.' },
            { name: 'Sweetheart', height: 112.24, color: '#b03352', angle: 196,
                description: 'A recessed heart outlines the top of the shade.' }
        ]
    },
    {
        name: 'Animals', keywords: 'wild wildlife nature creatures fauna',
        items: [
            { name: 'Sleepy Fox', height: 71, color: '#d35522', angle: 199, elevation: 20,
                keywords: 'foxes forest woodland mammal sleeping tail',
                description: 'A dozing fox with pointed ears and a tail curled around the side.' },
            { name: 'Hoot', height: 75.39, color: '#a35631', angle: 203, elevation: 19,
                keywords: 'birds avian owls forest woodland night sky low poly celestial',
                description: 'A little owl perches beneath crescent moons and stars.' },
            { name: 'Peacock', height: 125.24, color: '#007279', angle: 192, elevation: 16,
                keywords: 'birds avian peafowl feathers plumage low poly',
                description: 'A faceted peacock with a fluted fan of light.' }
        ]
    },
    {
        name: 'Architecture', keywords: 'buildings structures landmarks city skyline architectural towers',
        items: [
            { name: 'Taipei 101', height: 203.24, color: '#3a5360', angle: 208, elevation: 26,
                keywords: 'Taiwan skyscraper high rise tall',
                description: 'Eight stepped tiers echo the silhouette of Taipei 101.' },
            { name: 'Komorebi', height: 155.24, color: '#a62e23', angle: 203, elevation: 21,
                keywords: 'Japan Japanese temple shrine lantern',
                description: 'Light shines through three rows of windows under swept pagoda roofs.' }
        ]
    },
    {
        name: 'Custom', keywords: 'personalized personalised customize editor make your own',
        items: [
            { name: 'Lithophane', editor: 'lithophane', action: 'Design with photos', height: 108.44, keywords: 'pictures images memories panoramic continuous wrap',
                description: 'Light up individual photos or wrap a panorama around all six sides.' },
            { name: 'Parametric', editor: 'designer', action: 'Design a lamp', height: '91–211',
                keywords: '3d printable shape diffuser ribs twist spiral waves text monogram cylinder polygon pattern texture',
                description: 'Shape the base and diffuser, twist the ribs and add raised lettering.' }
        ]
    }
];

// Custom designs have no fixed mesh to preview in the catalog or AR.
const designs = categories.flatMap(category => category.items).filter(design => !design.editor);

function searchTerms(text) {
    return text.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f'’]/g, '').match(/[a-z0-9]+/g) || [];
}

function searchIndex(category, design) {
    const words = [category.name, category.keywords, design.name, design.description, design.keywords,
        design.easy && 'easy easier print', design.name.replaceAll(' ', '')];
    return searchTerms(words.filter(Boolean).join(' '));
}

// The designer passes the hardware choice in the local fragment. Preserve
// existing query links from the parts guide and AR previews.
const preferredHardware = (new URLSearchParams(location.search).get('hw') ??
    new URLSearchParams(location.hash.slice(1)).get('hw')) === 'neopixel' ? 'neopixel' : 'pcb';
const editorLink = name => name + '.html' + (name === 'designer' ? '#' : '?') + 'hw=' + preferredHardware;
const searchInput = document.querySelector('#design-search');
const clearSearch = document.querySelector('#clear-search');
const searchStatus = document.querySelector('#search-status');
const results = document.querySelector('#catalog-results');
document.querySelector('#back').href = 'setup-parts.html?hw=' + preferredHardware;
document.querySelector('#customize').href = editorLink('lithophane');
document.querySelector('#designer-link').href = editorLink('designer');
document.querySelector('#count').textContent = designs.length;

function downloadLink(design, slug, hardware) {
    const id = hardware.toLowerCase();
    const size = id === 'pcb' ? '100 mm PCB' : '67 mm NeoPixel ring';
    return `<a href="designs/linked-lamp-${slug}-${id}.zip" download
               title="${size}" aria-label="Download ${design.name} for a ${size} as a ZIP">
            <svg class="icon" aria-hidden="true"><use href="#download"/></svg>${hardware} ZIP
        </a>`;
}

function designCard(design) {
    const slug = designSlug(design);
    const editor = design.editor && editorLink(design.editor);
    const row = document.createElement('article');
    row.id = slug;
    const image = `<img src="designs/${slug}.webp" loading="lazy" alt="" width="480" height="480">`;
    const preview = design.editor
        ? `<a class="preview" href="${editor}" aria-label="Customize the ${design.name} lamp">
                ${image} ${design.name}
                <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 5l5 5M4 20l5-1L21 7a2 2 0 0 0-3 0L5 15z"/></svg>
            </a>`
        : `<button class="preview" type="button" aria-label="View ${design.name} in 3D" aria-haspopup="dialog">
                ${image} ${design.name}
                <svg class="icon" aria-hidden="true"><use href="#rotate"/></svg>
            </button>`;
    const downloads = design.editor
        ? `<a href="${editor}">${design.action}
                <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h16m-7-7 7 7-7 7"/></svg>
            </a>`
        : downloadLink(design, slug, 'PCB') + downloadLink(design, slug, 'NeoPixel');
    row.innerHTML = `
        <h3>${preview}</h3>
        <p>${design.description}</p>
        <div class="specs">
            <span>${design.height} mm</span>
            <span>${design.editor === 'designer' ? 'STL or STEP + STL' : design.editor ? 'STEP + STL' : (slug === 'stack' ? 3 : 2) + ' STEP files'}</span>
            ${design.easy ? '<span>Easy print</span>' : ''}
            ${design.editor ? '<span class="experimental">Experimental</span>' : ''}
            ${slug === 'peacock' ? '<span class="experimental">Base needs supports</span>' : ''}
        </div>
        <div class="downloads">${downloads}</div>`;
    if (!design.editor) {
        row.querySelector('.preview').addEventListener('click', () => openLamp(design, slug, preferredHardware));
    }
    return row;
}

const groups = categories.map(category => {
    const section = document.createElement('section');
    const id = designSlug(category);
    section.setAttribute('aria-labelledby', id);
    section.innerHTML = `<h2 id="${id}">${category.name}</h2><div class="design-list"></div>`;
    const list = section.querySelector('.design-list');
    const entries = category.items.map(design => {
        const row = designCard(design);
        list.append(row);
        return { row, index: searchIndex(category, design) };
    });
    results.append(section);

    return { section, entries };
});

function filterCatalog() {
    const terms = searchTerms(searchInput.value);
    let total = 0;
    for (const { section, entries } of groups) {
        let matches = 0;
        for (const { row, index } of entries) {
            // Match partial words as someone types, without matching "owl" inside "peafowl".
            row.hidden = !terms.every(term => index.some(word => word.startsWith(term)));
            if (!row.hidden) matches++;
        }
        section.hidden = matches === 0;
        total += matches;
    }
    clearSearch.hidden = !searchInput.value;
    searchStatus.textContent = !terms.length ? '' : total
        ? `${total} ${total === 1 ? 'design' : 'designs'} found`
        : 'No matching designs. Try “bird”, “tower” or “photo”.';
}

searchInput.addEventListener('input', filterCatalog);
clearSearch.addEventListener('click', () => {
    searchInput.value = '';
    filterCatalog();
    searchInput.focus();
});
filterCatalog();
if (location.hash.startsWith('#parametric&')) document.getElementById('parametric').scrollIntoView();

function designSlug(design) {
    return design.name.toLowerCase().replaceAll(' ', '-');
}
