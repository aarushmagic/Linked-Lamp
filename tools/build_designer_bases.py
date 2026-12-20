"""Prepare the designer's manufacturing meshes from both original Standard
STEP solids. Run python tools/build_designer_bases.py with the dependencies
listed in build_designs.py after any change to the base files.
"""
from base64 import b64encode
import json
import numpy as np

from build_designs import PCB, NEO, OUT, triangles


def prepare(folder, mount):
    source, = folder.glob(f'*Base ({mount}).step')
    faces = triangles(source, deflection=0.008, angle=0.05)
    # Weld the same geometric vertices across CAD faces, then put the
    # original floor on the print bed. No rounding to gallery coordinates.
    points, indices = np.unique(faces.reshape(-1, 3).round(7), axis=0, return_inverse=True)
    indices = indices.reshape(-1, 3)
    points[:, 2] += 3
    assert len(points) < 65536 and np.allclose(points[:, 2].min(), 0)
    assert np.allclose(points[:, 2].max(), 34.242)
    edges = np.vstack([indices[:, [j, (j+1) % 3]] for j in range(3)])
    assert len(np.unique(edges, axis=0)) == len(edges)
    assert np.all(np.unique(np.sort(edges), axis=0, return_counts=True)[1] == 2)

    # Only the four uninterrupted exterior rectangles are replaceable.
    # Keep their original triangles at the end of the buffer for Standard.
    panels = []
    corners = []
    for side in [1, 2, 4, 5]:
        angle = np.pi * side / 3
        normal = [np.cos(angle), np.sin(angle), 0]
        along = [-np.sin(angle), np.cos(angle), 0]
        on_face = np.abs(points @ normal - 44.934282891114) < 1e-6
        matches = np.all(on_face[indices], axis=1)
        panel = indices[matches]
        boundary = np.unique(panel)
        assert len(panel) == 2 and len(boundary) == 4
        for sign, z in [(-1, 0), (1, 0), (1, 31.242), (-1, 31.242)]:
            corner, = [k for k in boundary if abs(points[k, 2]-z) < 1e-6
                       and abs(points[k] @ along - sign*25.942820323027) < 1e-6]
            corners.append(corner)
        panels.append(panel)
        indices = indices[~matches]

    def pack(array, dtype):
        return b64encode(np.asarray(array, dtype=dtype).tobytes()).decode('ascii')

    return dict(points=pack(points, '<f4'), indices=pack(np.vstack([indices, *panels]), '<u2'),
                corners=[int(i) for i in corners])


if __name__ == '__main__':
    models = dict(pcb=prepare(PCB, 'M2.5'), neopixel=prepare(NEO, 'Spokes'))
    (OUT.parent / 'designer' / 'bases.js').write_text(
        '// Generated from the two Standard STEP solids by tools/build_designer_bases.py\n'
        f'const designerBases = {json.dumps(models, indent=4)};\n', encoding='ascii', newline='\n')
