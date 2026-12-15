"""Rebuild the main site's downloads and interactive meshes from the STEP files.

Run with Python 3, numpy and cadquery-ocp (or cadquery-ocp-novtk).
The separately rendered WebP posters live alongside the generated assets.
"""
from base64 import b64encode
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

import numpy as np
from OCP.BRep import BRep_Tool
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.STEPControl import STEPControl_Reader
from OCP.TopAbs import TopAbs_FACE, TopAbs_REVERSED
from OCP.TopExp import TopExp_Explorer
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS


ROOT = Path(__file__).resolve().parents[1]
MODELS = ROOT / "3D Models"
PCB = MODELS / "PCB Lamp - 100mm Hexagon"
NEO = MODELS / "Neopixel Lamp - 67mm Ring"
OUT = ROOT / "docs" / "designs"


def gallery_name(text):
    """Use the gallery names in downloads while retaining the original CAD paths."""
    return text.replace("Kite", "Crystal").replace("The Hug", "Hug")


def bundle(folder, slug, hardware):
    # Include one buildable set. The solid vase inputs and alternate mounting
    # options remain available in the CAD source folders.
    mount = "M2.5" if hardware == "PCB" else "Spokes"
    patterns = [f"*Base ({mount}).step", "*Diffuser.step"]
    if slug == "stack":
        patterns.append("*Collar.step")
    elif slug == "better-together":
        patterns.append("*Canopy.step")

    parts = []
    for pattern in patterns:
        matches = list(folder.glob(pattern))
        if len(matches) != 1:
            raise ValueError(f"Expected exactly one {pattern} in {folder}, found {len(matches)}")
        parts.append(matches[0])

    archive = OUT / f"linked-lamp-{slug}-{hardware.lower()}.zip"
    with ZipFile(archive, "w") as output:
        for part in parts:
            output.writestr(ZipInfo(gallery_name(part.name)), part.read_bytes(),
                            compress_type=ZIP_DEFLATED, compresslevel=9)
    return len(parts), archive.stat().st_size


def triangles(path):
    reader = STEPControl_Reader()
    reader.ReadFile(str(path))
    if not reader.TransferRoots():
        raise ValueError(f"Could not load {path}")
    shape = reader.OneShape()
    BRepMesh_IncrementalMesh(shape, 0.025, False, 0.1, True)
    faces = TopExp_Explorer(shape, TopAbs_FACE)
    result = []
    while faces.More():
        face = TopoDS.Face(faces.Current())
        location = TopLoc_Location()
        mesh = BRep_Tool.Triangulation_s(face, location)
        transform = location.Transformation()
        points = np.array([mesh.Node(i+1).Transformed(transform).Coord() for i in range(mesh.NbNodes())])
        indices = np.array([mesh.Triangle(i+1).Get() for i in range(mesh.NbTriangles())]) - 1
        if face.Orientation() == TopAbs_REVERSED:
            indices = indices[:, ::-1]
        result.append(points[indices])
        faces.Next()
    return np.concatenate(result)


def model(pcb, neo, slug):
    # The common diffuser is stored in print orientation. Seat it on the base.
    base = triangles(next(pcb.glob("*Base*.step")))
    spokes = triangles(next(neo.glob("*Spokes*.step")))
    shade = triangles(next(pcb.glob("*Diffuser.step"))) * [1, -1, -1]
    shade[:, :, 2] += 28.242 - shade[:, :, 2].min()
    trim = np.empty((0, 3, 3))
    if slug == "better-together":
        canopy = triangles(next(pcb.glob("*Canopy.step"))) * [1, -1, -1]
        c, s = 0.5, np.sqrt(3) / 2  # 60 degrees about Z
        trim = canopy @ [[c, s, 0], [-s, c, 0], [0, 0, 1]] + [0, 0, 128.442]

        def pair(part):
            other = part * [-1, -1, 1] + [47, 47 * np.sqrt(3), 0]
            return np.concatenate([part, other])

        base, spokes, trim, shade = map(pair, (base, spokes, trim, shade))

    # See lamp-viewer.js. Five uint32 lengths, signed XYZ in hundredths of a
    # millimetre, then uint16 triangle indices for the four parts in order.
    parts = [base, spokes, trim, shade]
    points = np.rint(np.concatenate(parts).reshape(-1, 3) * 100)
    assert np.abs(points).max() < 32768
    vertices, indices = np.unique(points.astype("<i2"), axis=0, return_inverse=True)
    assert len(vertices) <= 65536
    sizes = [vertices.size] + [len(part) * 3 for part in parts]
    packed = (np.array(sizes, dtype="<u4").tobytes() + vertices.tobytes()
              + indices.astype("<u2").tobytes())
    # A classic script can be loaded on demand over HTTPS or directly from disk.
    data = b64encode(packed).decode("ascii")
    (OUT / f"{slug}.mesh.js").write_text(
        f'document.currentScript.meshData = "{data}";\n', encoding="ascii", newline="\n")


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    for name in ["Standard"] + sorted(p.name for p in PCB.iterdir() if p.is_dir()):
        slug = gallery_name(name).lower().replace(" ", "-")
        pcb, neo = (PCB, NEO) if name == "Standard" else (PCB / name, NEO / name)
        model(pcb, neo, slug)
        print(gallery_name(name), bundle(pcb, slug, "PCB"), bundle(neo, slug, "NeoPixel"))
