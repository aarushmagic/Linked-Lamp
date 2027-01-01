"""Generate the six Flames STEP solids with numpy and cadquery-ocp-novtk 8.

Run before build_designs.py when changing the shapes. Coordinates are in mm.
The bases use the original assembly datum, the shades are crown down for printing.
"""
import numpy as np
from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
from OCP.BRepBuilderAPI import (BRepBuilderAPI_MakeEdge, BRepBuilderAPI_MakeFace,
    BRepBuilderAPI_MakePolygon, BRepBuilderAPI_MakeSolid, BRepBuilderAPI_MakeWire,
    BRepBuilderAPI_Sewing)
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.BRepLib import BRepLib
from OCP.BRepOffsetAPI import BRepOffsetAPI_ThruSections
from OCP.BRepPrimAPI import BRepPrimAPI_MakeCylinder, BRepPrimAPI_MakePrism
from OCP.collections import Array1_double, Array1_int, Array1_gp_Pnt, Array2_double, Array2_gp_Pnt
from OCP.GC import GC_MakeArcOfCircle
from OCP.Geom import Geom_BSplineCurve, Geom_BSplineSurface
from OCP.gp import gp_Ax2, gp_Ax3, gp_Circ, gp_Cylinder, gp_Dir, gp_Pnt, gp_Vec
from OCP.IFSelect import IFSelect_RetDone
from OCP.ShapeUpgrade import ShapeUpgrade_UnifySameDomain
from OCP.STEPControl import STEPControl_AsIs, STEPControl_Reader, STEPControl_Writer
from OCP.TopAbs import TopAbs_SOLID
from OCP.TopExp import TopExp_Explorer
from OCP.TopoDS import TopoDS

from build_designs import FLAMES, FLAME_NAMES, NEO, PCB

HEIGHT, SOCKET, CAP = 180, 4, 1
OUTER = 52.4
INNER = OUTER - .40
LIP = INNER - .267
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


def surround(radius, flat, z, h):
    # Fill only the space outside the original shell. This retains the PCB
    # insert or the NeoPixel ledges and their wiring notches up to full height.
    axis = gp_Ax2(gp_Pnt(0, 0, z), gp_Dir(0, 0, 1))
    cylinder = BRepPrimAPI_MakeCylinder(axis, radius, h).Shape()
    footprint = BRepBuilderAPI_MakeFace(polygon(hexagon(flat, z))).Face()
    prism = BRepPrimAPI_MakePrism(footprint, gp_Vec(0, 0, h)).Shape()
    return BRepAlgoAPI_Cut(cylinder, prism).Shape()


def access(side, z, radius, half_span=0):
    # Keep a flat sill and flare the roof at 45 degrees. A fingertip or a
    # plug housing can reach the original face despite the extra wall depth.
    loft = BRepOffsetAPI_ThruSections(True, True)
    for depth in (0, OUTER - FLAT + 1):
        x = side * (FLAT + depth)
        mid, r = z + depth/2, radius + depth/2
        wire = BRepBuilderAPI_MakeWire()
        for sign in (1, -1):
            y = sign * half_span
            bottom = gp_Pnt(x, y, mid-sign*r)
            top = gp_Pnt(x, y, mid+sign*r)
            arc = GC_MakeArcOfCircle(bottom, gp_Pnt(x, y+sign*r, mid), top)
            wire.Add(BRepBuilderAPI_MakeEdge(arc.Value()).Edge())
            if half_span:
                wire.Add(BRepBuilderAPI_MakeEdge(top, gp_Pnt(x, -y, mid+sign*r)).Edge())
        loft.AddWire(wire.Wire())
    loft.Build()
    return loft.Shape()


def drum(source, usb_z):
    trim = surround(OUTER, FLAT, FLOOR, SEAT - FLOOR)
    trim = BRepAlgoAPI_Cut(trim, access(-1, 9.271, 9.8)).Shape()
    trim = BRepAlgoAPI_Cut(trim, access(1, usb_z, 5.6, 5.8)).Shape()
    lip = surround(LIP, FLAT - .7, SEAT, 3)
    body = BRepAlgoAPI_Fuse(read(source), trim).Shape()
    merged = BRepAlgoAPI_Fuse(body, lip).Shape()
    clean = ShapeUpgrade_UnifySameDomain(merged)
    clean.Build()
    return clean.Shape()


def levels(z, values):
    return np.interp(z, [4, 10, 20, 35, 50, 65, 80, 98, 120, 144, 164, 174, 179], values)


def profile(name, z, angle):
    # Three broad folds rotate through the belly and fade into a round neck.
    radius = levels(z, [OUTER, 52.6, 54, 60, 64, 63, 59, 50, 37, 24, 16.5, 13.2, 12])
    amplitude = levels(z, [0, .4, 2, 5, 7.5, 8.5, 7.2, 5, 2.5, 1, .2, 0, 0])
    phase = (z-64) * .064
    if name == "Reed":
        amplitude *= .64
    if name == "Gale":
        phase += .25
    return radius + amplitude * (np.cos(3*angle - phase) - .23 * np.sin(angle))


def section(name, z, row, inside):
    """Control points for one full turn, starting at -30 degrees."""
    ribs = {"Reed": 42, "Gale": 36}.get(name)
    if ribs:
        # Paired poles form a narrow rounded crest with a broader root.
        fraction = (np.arange(ribs)[:, None] + [.075, .12, .26, .74, .88, .925]).flatten() / ribs
    else:
        count = 144 if name == "Wicker" else 72
        fraction = (np.arange(count) + .5) / count
    socket = INNER if inside else OUTER
    if ribs and inside:
        # Thicken the backing before the fins emerge. Otherwise a slicer can
        # split the single socket perimeter into little islands at the roots.
        socket -= .42 * np.clip((z-SOCKET)/5, 0, 1)
    a = 2*np.pi*fraction - np.pi/6
    circle = socket * np.exp(1j*a)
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
    return circle * (1-blend) + radius * np.exp(1j*a) * blend


def knots(count, degree):
    n = count - degree
    values, mult = Array1_double(1, n+1), Array1_int(1, n+1)
    for i in range(n+1):
        values.SetValue(i+1, i)
        mult.SetValue(i+1, degree+1 if i in (0, n) else 1)
    return values, mult


def round_edge(radius, sector, width):
    # An exact rational quadratic arc matches the cylindrical socket. Insert
    # knots without changing the arc so it shares the panel's pole count.
    poles, weights = Array1_gp_Pnt(1, 3), Array1_double(1, 3)
    for i in range(1, 4):
        a = (2-i)*np.pi/6 - sector*np.pi/3
        w = np.cos(np.pi/6) if i == 2 else 1.
        poles.SetValue(i, gp_Pnt(radius*np.cos(a)/w, radius*np.sin(a)/w, HEIGHT-SOCKET))
        weights.SetValue(i, w)
    values, mult = knots(3, 2)
    values.SetValue(2, width)
    arc = Geom_BSplineCurve(poles, weights, values, mult, 2)
    for index in range(1, width):
        arc.InsertKnot(index)
    return arc


def wall(sew, name, inside):
    radius = INNER if inside else OUTER
    axis = gp_Ax2(gp_Pnt(0, 0, HEIGHT), gp_Dir(0, 0, 1))
    cylinder = gp_Cylinder(gp_Ax3(axis), radius)
    rim = BRepBuilderAPI_MakeWire()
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
        poles = Array2_gp_Pnt(1, width+2, 1, len(rows))
        weights = Array2_double(1, width+2, 1, len(rows))
        weights.Init(1.)
        arc = round_edge(radius, k, width)
        for i in range(1, width+3):
            poles.SetValue(i, 1, arc.Pole(i))
            weights.SetValue(i, 1, arc.Weight(i))
        for b, z in enumerate(rows[1:], 1):
            for a, p in enumerate(patch[b]):
                poles.SetValue(a+1, b+1, gp_Pnt(p.real, -p.imag, HEIGHT-z))
        surface = Geom_BSplineSurface(poles, weights, u, v, um, vm, 2, 3)
        sew.Add(BRepBuilderAPI_MakeFace(surface, 1e-7).Face())
        crown.Add(BRepBuilderAPI_MakeEdge(surface.VIso(v.Last())).Edge())
        low, high = (k-.5)*np.pi/3, (k+.5)*np.pi/3
        sew.Add(BRepBuilderAPI_MakeFace(cylinder, low, high, -SOCKET, 0).Face())
        rim.Add(BRepBuilderAPI_MakeEdge(gp_Circ(axis, radius), low, high).Edge())
    sew.Add(BRepBuilderAPI_MakeFace(crown.Wire(), True).Face())
    return rim.Wire()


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
    for folder, hardware, mount, usb_z in [(PCB, "PCB 100mm", "M2.5", 13.208),
                                          (NEO, "NeoPixel 67mm", "Spokes", 3.81)]:
        source, = folder.glob(f"*Base ({mount}).step")
        write(drum(source, usb_z), f"Flames - {hardware} - Base ({mount})")
    for name in FLAME_NAMES:
        write(shade(name), f"{name} - Diffuser")
