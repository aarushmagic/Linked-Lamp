// Height in mm, preview color and viewing angle match the assembled STEP models.
const designs = [
    { name: 'Standard', height: 108.4, color: '#29628c', easy: true,
        description: 'The original straight-sided hexagon with a recessed logo.' },
    { name: 'Crystal', height: 129.24, color: '#514f93',
        description: 'A compact shade with sharply cut diamond facets.' },
    { name: 'Crystal II', height: 141.2, color: '#5848a3', easy: true,
        description: 'Broad crystal facets taper to a flat crown.' },
    { name: 'Twist', height: 125.2, color: '#b55c16', easy: true,
        description: 'Six smooth faces turn 34° from base to top.' },
    { name: 'Infinity', height: 180.2, color: '#2c5e9e', easy: true,
        description: 'A tall, twisting shade with a narrow waist.' },
    { name: 'Fanfold', height: 107.24, color: '#a45522', easy: true,
        description: 'Thirty pleats fan out from a hexagonal base.' },
    { name: 'Stack', height: 81.2, color: '#007776', easy: true,
        description: 'The included hex collar keeps stacked lamps aligned.' },
    { name: 'Relay', height: 78.04, color: '#19705e',
        description: 'Raised hex rings slot into the base of the next lamp.' },
    { name: 'Hug', height: 103.2, color: '#c85434', angle: 210, easy: true,
        description: 'Two curved arms wrap around a rounded shade.' },
    { name: 'Heartbeat', height: 107.2, color: '#aa193f', angle: 230, easy: true,
        description: 'A pulse line runs around the base below a beveled shade.' },
    { name: 'Heart', height: 134.2, color: '#ad355c', angle: 196, easy: true,
        description: 'A hexagonal shade opens into a heart at the top.' },
    { name: 'Sweetheart', height: 112.24, color: '#b03352', angle: 196,
        description: 'A recessed heart outlines the top of the shade.' },
    { name: 'Better Together', height: 131.4, color: '#983758', angle: 344, easy: true,
        description: 'Print two sets with the included canopy to form a heart.' }
];

const preferredHardware = new URLSearchParams(location.search).get('hw') === 'neopixel' ? 'neopixel' : 'pcb';
const jump = document.querySelector('.jump select');
const list = document.querySelector('tbody');
document.querySelector('#back').href = 'setup-parts.html?hw=' + preferredHardware;
document.querySelector('#count').textContent = designs.length;

function downloadCell(design, slug, hardware, icon) {
    const id = hardware.toLowerCase();
    const fileCount = slug === 'stack' || slug === 'better-together' ? 3 : 2;
    return `<td class="${id}">
        <span class="hardware"><svg aria-hidden="true"><use href="#${icon}"/></svg>${hardware}</span>
        <a href="designs/linked-lamp-${slug}-${id}.zip" download
           aria-label="Download ${design.name} for ${hardware} as a ZIP">
            <svg aria-hidden="true"><use href="#download"/></svg>Download ZIP
        </a>
        <small>${fileCount} STEP files</small>
    </td>`;
}

for (const design of designs) {
    const slug = design.name.toLowerCase().replaceAll(' ', '-');
    const row = list.insertRow();
    row.id = slug;
    row.style.setProperty('--base', design.color);
    row.innerHTML = `<th scope="row">
        <div class="design">
            <button class="preview" type="button" aria-label="View ${design.name} in 3D" aria-haspopup="dialog">
                <img src="designs/${slug}.webp" loading="lazy" alt="" width="480" height="480">
                <span><svg aria-hidden="true"><use href="#rotate"/></svg>3D</span>
            </button>
            <div class="details">
                <h2>${design.name}</h2>
                <p>${design.description}</p>
                <div class="specs">
                    <span><svg aria-hidden="true"><use href="#height"/></svg>${design.height} mm</span>
                    ${design.easy ? '<span>Easier to Print</span>' : ''}
                </div>
            </div>
        </div>
    </th>
    ${downloadCell(design, slug, 'PCB', 'board')}
    ${downloadCell(design, slug, 'NeoPixel', 'ring')}`;

    row.querySelector('.preview').addEventListener('click', () => openLamp(design, slug, preferredHardware));
    jump.add(new Option(design.name, slug));
}

jump.addEventListener('change', () => {
    if (!jump.value) return;
    const row = document.getElementById(jump.value);
    row.scrollIntoView({ block: 'start' });
    row.querySelector('.preview').focus({ preventScroll: true });
    jump.value = '';
});
