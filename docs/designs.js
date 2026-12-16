// Height in mm, preview color and viewing angle match the assembled STEP models.
const designs = [
    { name: 'Standard', height: 108.44, color: '#29628c', easy: true,
        description: 'The original straight-sided hexagon with a recessed logo.' },
    { name: 'Crystal', height: 129.24, color: '#514f93',
        description: 'A compact shade with sharply cut diamond facets.' },
    { name: 'Crystal II', height: 141.24, color: '#5848a3', easy: true,
        description: 'Broad crystal facets taper to a flat crown.' },
    { name: 'Twist', height: 125.24, color: '#b55c16', easy: true,
        description: 'Six smooth faces turn 34° from base to top.' },
    { name: 'Infinity', height: 180.24, color: '#2c5e9e', easy: true,
        description: 'A tall, twisting shade with a narrow waist.' },
    { name: 'Fanfold', height: 107.24, color: '#a45522', easy: true,
        description: 'Thirty pleats fan out from a hexagonal base.' },
    { name: 'Stack', height: 81.24, color: '#007776', easy: true,
        description: 'The included hex collar keeps stacked lamps aligned.' },
    { name: 'Relay', height: 78.04, color: '#19705e',
        description: 'Raised hex rings slot into the base of the next lamp.' },
    { name: 'Hug', height: 103.24, color: '#c85434', angle: 210, easy: true,
        description: 'Two curved arms wrap around a rounded shade.' },
    { name: 'Heartbeat', height: 107.24, color: '#aa193f', angle: 230, easy: true,
        description: 'A pulse line runs around the base below a beveled shade.' },
    { name: 'Heart', height: 134.24, color: '#ad355c', angle: 196, easy: true,
        description: 'A hexagonal shade opens into a heart at the top.' },
    { name: 'Sweetheart', height: 112.24, color: '#b03352', angle: 196,
        description: 'A recessed heart outlines the top of the shade.' },
    { name: 'Better Together', height: 131.44, color: '#983758', angle: 344, easy: true,
        description: 'Print two sets with the included canopy to form a heart.' }
];

const preferredHardware = new URLSearchParams(location.search).get('hw') === 'neopixel' ? 'neopixel' : 'pcb';
const jump = document.querySelector('.jump select');
const list = document.querySelector('.design-list');
document.querySelector('#back').href = 'setup-parts.html?hw=' + preferredHardware;
// The custom diffuser has its own editor instead of a static AR mesh.
document.querySelector('#count').textContent = designs.length + 1;

function downloadLink(design, slug, hardware) {
    const id = hardware.toLowerCase();
    return `<a class="download-btn" href="designs/linked-lamp-${slug}-${id}.zip" download
               aria-label="Download ${design.name} for ${hardware} as a ZIP">
            <svg aria-hidden="true"><use href="#download"/></svg>${hardware} ZIP
        </a>`;
}

function designSlug(design) {
    return design.name.toLowerCase().replaceAll(' ', '-');
}

for (const design of designs) {
    const slug = designSlug(design);
    const row = document.createElement('article');
    row.id = slug;
    const fileCount = slug === 'stack' || slug === 'better-together' ? 3 : 2;
    row.innerHTML = `
        <button class="preview poster" type="button" aria-label="View ${design.name} in 3D" aria-haspopup="dialog">
            <img src="designs/${slug}.webp" loading="lazy" alt="" width="480" height="480">
            <span><svg aria-hidden="true"><use href="#rotate"/></svg>3D</span>
        </button>
        <h2>${design.name}</h2>
        <p>${design.description}</p>
        <div class="specs">
            <span>${design.height} mm</span>
            <span>${fileCount} STEP files</span>
            ${design.easy ? '<span>Easier to print</span>' : ''}
        </div>
        <div class="downloads">
            ${downloadLink(design, slug, 'PCB')}
            ${downloadLink(design, slug, 'NeoPixel')}
        </div>`;

    list.append(row);
    row.querySelector('.preview').addEventListener('click', () => openLamp(design, slug, preferredHardware));
    jump.add(new Option(design.name, slug));
    if (slug === 'standard') {
        const editor = 'lithophane.html?hw=' + preferredHardware;
        document.querySelector('#customize').href = editor;
        const custom = document.createElement('article');
        custom.id = 'lithophane';
        custom.innerHTML = `
            <a class="preview poster" href="${editor}" aria-label="Customize the Lithophane lamp">
                <img src="designs/lithophane.webp" width="480" height="480" alt="">
                <span><svg aria-hidden="true"><use href="#rotate"/></svg>Customize</span>
            </a>
            <h2>Lithophane</h2>
            <p>Light up your photos on six walls and the top. Fits either standard base.</p>
            <div class="specs">
                <span>108.44 mm</span><span>STEP + custom STL</span>
                <span class="experimental">Experimental</span>
            </div>
            <div class="downloads">
                <a class="download-btn" href="${editor}">Design with photos
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h16m-7-7 7 7-7 7"/></svg>
                </a>
            </div>`;
        list.append(custom);
        jump.add(new Option('Lithophane', 'lithophane'));
    }
}

jump.addEventListener('change', () => {
    if (!jump.value) return;
    const row = document.getElementById(jump.value);
    row.scrollIntoView({ block: 'start' });
    row.querySelector('.preview').focus({ preventScroll: true });
    jump.value = '';
});
