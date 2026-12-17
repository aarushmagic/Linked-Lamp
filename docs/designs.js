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
document.querySelector('#count').textContent = designs.length;

function downloadLink(design, slug, hardware) {
    const id = hardware.toLowerCase();
    const size = id === 'pcb' ? '100 mm PCB' : '67 mm NeoPixel ring';
    return `<a href="designs/linked-lamp-${slug}-${id}.zip" download
               title="${size}" aria-label="Download ${design.name} for a ${size} as a ZIP">
            <svg class="icon" aria-hidden="true"><use href="#download"/></svg>${hardware} ZIP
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
        <h2><button class="preview" type="button" aria-label="View ${design.name} in 3D" aria-haspopup="dialog">
            <img src="designs/${slug}.webp" loading="lazy" alt="" width="480" height="480">
            ${design.name}
            <svg class="icon" aria-hidden="true"><use href="#rotate"/></svg>
        </button></h2>
        <p>${design.description}</p>
        <div class="specs">
            <span>${design.height} mm</span>
            <span>${fileCount} STEP files</span>
            ${design.easy ? '<span>Easy print</span>' : ''}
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
            <h2><a class="preview" href="${editor}" aria-label="Customize the Lithophane lamp">
                <img src="designs/lithophane.webp" width="480" height="480" alt="">
                Lithophane
                <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 5l5 5M4 20l5-1L21 7a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0L5 15z"/></svg>
            </a></h2>
            <p>Light up your photos on the six sides and top of the standard lamp.</p>
            <div class="specs">
                <span>108.44 mm</span><span>STEP + STL</span>
                <span class="experimental">Experimental</span>
            </div>
            <div class="downloads">
                <a href="${editor}">Design with photos
                    <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h16m-7-7 7 7-7 7"/></svg>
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
