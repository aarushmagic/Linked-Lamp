"""Generate the six Flames STEP solids with numpy and cadquery-ocp-novtk 8.

Run before build_designs.py when changing the shapes. Coordinates are in mm.
The bases use the original assembly datum, the shades are crown down for printing.
"""
import numpy as np
from OCP.BRepAlgoAPI import BRepAlgoAPI_Common, BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
from OCP.BRepBuilderAPI import (BRepBuilderAPI_MakeEdge, BRepBuilderAPI_MakeFace,
    BRepBuilderAPI_MakePolygon, BRepBuilderAPI_MakeSolid, BRepBuilderAPI_MakeWire,
    BRepBuilderAPI_Sewing)
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.BRepLib import BRepLib
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder, BRepPrimAPI_MakePrism
from OCP.collections import Array1_double, Array1_int, Array2_gp_Pnt
from OCP.Geom import Geom_BSplineSurface
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt, gp_Vec
from OCP.IFSelect import IFSelect_RetDone
from OCP.ShapeUpgrade import ShapeUpgrade_UnifySameDomain
from OCP.STEPControl import STEPControl_AsIs, STEPControl_Reader, STEPControl_Writer
from OCP.TopAbs import TopAbs_SOLID
from OCP.TopExp import TopExp_Explorer
from OCP.TopoDS import TopoDS

from build_designs import FLAMES, FLAME_NAMES, NEO, PCB

HEIGHT, SOCKET, CAP = 180, 4, 1
INNER, OUTER = 44.5012596571347, 44.9012596571347
FLAT, FLOOR, SEAT = 44.934282891114, -3, 28.242


def solid(shape):
    parts = TopExp_Explorer(shape, TopAbs_SOLID)
    if not parts.More():
        raise ValueError("Expected one solid")
    result = TopoDS.Solid(parts.Current())
    parts.Next()
    if parts.More() or not BRepCheck_Analyzer(result).IsValid():
        raise ValueError("Expected one valid solid")
    return result


def read(path):
    reader = STEPControl_Reader()
    if reader.ReadFile(str(path)) != IFSelect_RetDone or reader.TransferRoots() != 1:
        raise ValueError(f"Could not read {path}")
    return solid(reader.OneShape())


def write(shape, name):
    path = FLAMES / (name + ".step")
    writer = STEPControl_Writer()
    if writer.Transfer(solid(shape), STEPControl_AsIs) != IFSelect_RetDone:
        raise ValueError(f"Could not transfer {name}")
    if writer.Write(str(path)) != IFSelect_RetDone:
        raise OSError(f"Could not write {path}")
    read(path)  # Check the exported B-rep, too.


def polygon(points):
    wire = BRepBuilderAPI_MakePolygon()
    for point in points:
        wire.Add(gp_Pnt(*point))
    wire.Close()
    return wire.Wire()


def hexagon(flat, z):
    angles = np.radians(np.arange(-30, 330, 60))
    radius = flat / np.cos(np.pi / 6)
    return np.column_stack((radius * np.cos(angles), radius * np.sin(angles), np.full(6, z)))


def drum(source):
    # Only add material OUTSIDE the Standard hexagon, below the shoulder.
    # Clip at the two control planes so neither port nor sensor gets buried.
    h = SEAT - FLOOR
    axis = gp_Ax2(gp_Pnt(0, 0, FLOOR), gp_Dir(0, 0, 1))
    cylinder = BRepPrimAPI_MakeCylinder(axis, 52.4, h).Shape()
    limits = BRepPrimAPI_MakeBox(gp_Pnt(-FLAT, -60, FLOOR), 2*FLAT, 120, h).Shape()
    outside = BRepAlgoAPI_Common(cylinder, limits).Shape()
    footprint = BRepBuilderAPI_MakeFace(polygon(hexagon(FLAT, FLOOR))).Face()
    prism = BRepPrimAPI_MakePrism(footprint, gp_Vec(0, 0, h)).Shape()
    trim = BRepAlgoAPI_Cut(outside, prism).Shape()
    merged = BRepAlgoAPI_Fuse(read(source), trim).Shape()
    clean = ShapeUpgrade_UnifySameDomain(merged)
    clean.Build()
    return clean.Shape()


def levels(z, values):
    return np.interp(z, [4, 10, 20, 35, 50, 65, 80, 98, 120, 144, 164, 174, 179], values)


def profile(name, z, angle):
    # Three broad folds rotate through the belly and fade into a round neck.
    radius = levels(z, [47, 48, 52, 60, 64, 63, 59, 50, 37, 24, 16.5, 13.2, 12])
    amplitude = levels(z, [0, .4, 2, 5, 7.5, 8.5, 7.2, 5, 2.5, 1, .2, 0, 0])
    phase = (z-64) * .064
    if name == "Reed":
        amplitude *= .64
    if name == "Gale":
        phase += .25
    return radius + amplitude * (np.cos(3*angle - phase) - .23 * np.sin(angle))


def section(name, z, row, inside):
    """Control points for one full turn, starting at the -30 degree hex corner."""
    ribs = {"Reed": 42, "Gale": 36}.get(name)
    if ribs:
        # Paired poles form a narrow rounded crest with a broader root.
        fraction = (np.arange(ribs)[:, None] + [.075, .12, .26, .74, .88, .925]).flatten() / ribs
    else:
        count = 144 if name == "Wicker" else 72
        fraction = (np.arange(count) + .5) / count
    side = np.floor(6 * fraction)
    flat = INNER if inside else OUTER
    if ribs and inside:
        # Thicken the backing before the fins emerge. Otherwise a slicer can
        # split the single socket perimeter into little islands at the roots.
        flat -= .42 * np.clip((z-SOCKET)/5, 0, 1)
    hex_xy = flat * np.exp(1j * side * np.pi/3) * (1 + 1j * (12*fraction - 2*side - 1) / np.sqrt(3))
    a = 2*np.pi*fraction - np.pi/6
    turn = np.radians(262)
    if ribs:
        wave = levels(z, [0, 0, .3, .75, 1, 1, .9, .6, .35, .18, .07, 0, 0])
        a += wave * np.sin((z-53)/19) * (.022 if name == "Reed" else .07)
    angle = a - turn
    radius = profile(name, z, angle)
    if ribs:
        depth = levels(z, [0, 2, 4, 7, 9, 9, 8, 7, 6, 4.5, 2.5, 1, 0])
        radius -= depth * .72
        radius += -.82 if inside else depth * np.tile([1, 0, 0, 0, 0, 1], ribs)
    elif name == "Wicker":
        # Stagger high points on alternate courses. A continuous inner wall
        # keeps light diffused underneath the raised diamond weave.
        relief = levels(z, [0, .4, .85, 1, 1, 1, 1, 1, 1, .9, .65, .35, 0])
        # Reduce the weave depth where the underlying fold already leans out.
        slope = (profile(name, z-4, angle) - profile(name, z+4, angle)) / 8
        depth = relief * np.clip(4.8 * (.92 - slope), .18, 2.4)
        radius += -.97 if inside else depth * (-1.)**(np.arange(count) + row)
    elif inside:
        radius -= .50
    t = np.clip((z-SOCKET)/16, 0, 1)
    blend = t*t*(3 - 2*t)
    return hex_xy * (1-blend) + radius * np.exp(1j*a) * blend


def knots(count, degree):
    n = count - degree
    values, mult = Array1_double(1, n+1), Array1_int(1, n+1)
    for i in range(n+1):
        values.SetValue(i+1, i)
        mult.SetValue(i+1, degree+1 if i in (0, n) else 1)
    return values, mult


def wall(sew, name, inside):
    # The first and last poles along each patch sit at a hex corner. Above
    # the socket use the midpoint between adjacent poles for a smooth seam.
    flat = INNER if inside else OUTER
    rim, start = hexagon(flat, HEIGHT), hexagon(flat, HEIGHT-SOCKET)
    rows = np.linspace(SOCKET, HEIGHT-CAP, 63 if name == "Wicker" else 41)
    if not inside:
        rows = np.append(rows, HEIGHT)
    points = np.array([section(name, z, j, inside) for j, z in enumerate(rows)])
    width = points.shape[1] // 6
    u, um = knots(width+2, 2)
    v, vm = knots(len(rows), 3)
    crown = BRepBuilderAPI_MakeWire()
    for k in range(6):
        i, j = k*width, (k+1)*width
        patch = np.take(points, np.arange(i-1, j+1), axis=1, mode="wrap")
        patch[:, 0] = (patch[:, 0] + patch[:, 1])/2
        patch[:, -1] = (patch[:, -1] + patch[:, -2])/2
        patch[0, 0] = complex(*start[k, :2])
        patch[0, -1] = complex(*start[(k+1)%6, :2])
        poles = Array2_gp_Pnt(1, width+2, 1, len(rows))
        for b, z in enumerate(rows):
            for a, p in enumerate(patch[b]):
                poles.SetValue(a+1, b+1, gp_Pnt(p.real, -p.imag, HEIGHT-z))
        surface = Geom_BSplineSurface(poles, u, v, um, vm, 2, 3)
        sew.Add(BRepBuilderAPI_MakeFace(surface, 1e-7).Face())
        crown.Add(BRepBuilderAPI_MakeEdge(surface.VIso(v.Last())).Edge())
        end = (k+1)%6
        band = polygon([rim[k], rim[end], start[end], start[k]])
        sew.Add(BRepBuilderAPI_MakeFace(band).Face())
    sew.Add(BRepBuilderAPI_MakeFace(crown.Wire(), True).Face())
    return polygon(rim)


def shade(name):
    sew = BRepBuilderAPI_Sewing()
    rim = BRepBuilderAPI_MakeFace(wall(sew, name, False))
    rim.Add(TopoDS.Wire(wall(sew, name, True).Reversed()))
    sew.Add(rim.Face())
    sew.Perform()
    if sew.NbFreeEdges() or sew.NbMultipleEdges():
        raise ValueError(f"Open or non-manifold shell in {name}")
    body = BRepBuilderAPI_MakeSolid(TopoDS.Shell(sew.SewedShape())).Solid()
    if not BRepLib.OrientClosedSolid_s(body):
        raise ValueError(f"Could not orient {name}")
    return body


if __name__ == "__main__":
    FLAMES.mkdir(exist_ok=True)
    for folder, hardware, mount in [(PCB, "PCB 100mm", "M2.5"), (NEO, "NeoPixel 67mm", "Spokes")]:
        source, = folder.glob(f"*Base ({mount}).step")
        write(drum(source), f"Flames - {hardware} - Base ({mount})")
    for name in FLAME_NAMES:
        write(shade(name), f"{name} - Diffuser")
