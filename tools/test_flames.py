"""Run python tools/test_flames.py after building the Flames CAD and downloads."""
import unittest
from zipfile import ZipFile

import numpy as np
from OCP.BRep import BRep_Tool
from OCP.BRepAlgoAPI import BRepAlgoAPI_Common, BRepAlgoAPI_Fuse
from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeFace, BRepBuilderAPI_Transform
from OCP.BRepGProp import BRepGProp
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder, BRepPrimAPI_MakePrism
from OCP.Geom import Geom_CylindricalSurface
from OCP.GProp import GProp_GProps
from OCP.gp import gp_Ax1, gp_Ax2, gp_Dir, gp_Pnt, gp_Trsf, gp_Vec
from OCP.TopAbs import TopAbs_FACE, TopAbs_SOLID, TopAbs_VERTEX
from OCP.TopExp import TopExp_Explorer
from OCP.TopoDS import TopoDS

from build_designs import FLAMES, FLAME_NAMES, NEO, OUT, PCB
from build_flames import hexagon, polygon, read, solid


def parts(shape, kind):
    explorer = TopExp_Explorer(shape, kind)
    while explorer.More():
        yield explorer.Current()
        explorer.Next()


def vertices(shape):
    points = [BRep_Tool.Pnt_s(TopoDS.Vertex(v)).Coord() for v in parts(shape, TopAbs_VERTEX)]
    return np.unique(np.round(points, 7), axis=0)


def face_properties(shape):
    result = []
    for face in parts(shape, TopAbs_FACE):
        props = GProp_GProps()
        BRepGProp.SurfaceProperties_s(face, props)
        result.append((*props.CentreOfMass().Coord(), props.Mass()))
    return sorted(np.round(result, 6).tolist())


def cylinder_area(shape, radius):
    area = 0
    for face in parts(shape, TopAbs_FACE):
        surface = BRep_Tool.Surface_s(TopoDS.Face(face))
        if isinstance(surface, Geom_CylindricalSurface) and abs(surface.Radius()-radius) < 1e-6:
            props = GProp_GProps()
            BRepGProp.SurfaceProperties_s(face, props)
            area += props.Mass()
    return area


class FlameTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.bases = {}
        for hw, folder, mount in [('pcb', PCB, 'M2.5'), ('neopixel', NEO, 'Spokes')]:
            path, = FLAMES.glob(f'*Base ({mount}).step')
            standard, = folder.glob(f'*Base ({mount}).step')
            cls.bases[hw] = path, read(path), read(standard)

    def test_hardware_unchanged(self):
        # Clip to the two levels of the original shell. Compare every internal
        # face, including the hex PCB seat, spokes, ring and wiring notches.
        floor = BRepBuilderAPI_MakeFace(polygon(hexagon(44.934282891114, -4))).Face()
        top = BRepBuilderAPI_MakeFace(polygon(hexagon(44.234282891114, 28.242))).Face()
        envelope = BRepAlgoAPI_Fuse(BRepPrimAPI_MakePrism(floor, gp_Vec(0, 0, 32.242)).Shape(),
                                    BRepPrimAPI_MakePrism(top, gp_Vec(0, 0, 4)).Shape()).Shape()
        for hw, (_, base, original) in self.bases.items():
            with self.subTest(hardware=hw):
                clipped = BRepAlgoAPI_Common(base, envelope)
                clipped.SimplifyResult()  # Merge coplanar faces split by the new circular shoulder.
                core = solid(clipped.Shape())
                np.testing.assert_array_equal(vertices(core), vertices(original))
                self.assertEqual(face_properties(core), face_properties(original))

    def assert_clear(self, a, b):
        overlap = BRepAlgoAPI_Common(a, b)
        self.assertTrue(overlap.IsDone())
        self.assertFalse(list(parts(overlap.Shape(), TopAbs_SOLID)))

    def test_access_and_lip(self):
        for hw, (_, base, _) in self.bases.items():
            with self.subTest(hardware=hw):
                # Check a 16 x 10 mm plug housing and an 18 mm fingertip can
                # reach the old control faces through the round surround.
                port = 13.208 if hw == 'pcb' else 3.81
                plug = BRepPrimAPI_MakeBox(gp_Pnt(44.935, -8, port-5), 12, 16, 10).Shape()
                axis = gp_Ax2(gp_Pnt(-44.935, 0, 9.271), gp_Dir(-1, 0, 0))
                self.assert_clear(base, plug)
                self.assert_clear(base, BRepPrimAPI_MakeCylinder(axis, 9, 12).Shape())
                self.assertAlmostEqual(cylinder_area(base, 51.733), 2*np.pi*51.733*3, places=4)

    def test_socket_and_downloads(self):
        flip = gp_Trsf()
        flip.SetRotation(gp_Ax1(gp_Pnt(), gp_Dir(1, 0, 0)), np.pi)
        flip.SetTranslationPart(gp_Vec(0, 0, 28.242 + 180))
        for name in FLAME_NAMES:
            path = FLAMES / f'{name} - Diffuser.step'
            shade = read(path)
            points = vertices(shade)
            self.assertEqual((points[:, 2].min(), points[:, 2].max()), (0, 180))
            # Both sides of the 4 mm socket are full cylinders. The 52 mm
            # inside radius leaves 0.267 mm of clearance around the lip.
            for radius in (52, 52.4):
                self.assertAlmostEqual(cylinder_area(shade, radius), 2*np.pi*radius*4, places=4)
            seated = BRepBuilderAPI_Transform(shade, flip).Shape()
            for hw, (base_path, base, _) in self.bases.items():
                with self.subTest(design=name, hardware=hw):
                    self.assert_clear(base, seated)
                    with ZipFile(OUT / f'linked-lamp-{name.lower()}-{hw}.zip') as archive:
                        self.assertCountEqual(archive.namelist(), [base_path.name, path.name])
                        for file in (base_path, path):
                            # Git can convert STEP line endings on Windows checkout.
                            packed = archive.read(file.name).replace(b'\r\n', b'\n')
                            self.assertEqual(packed, file.read_bytes().replace(b'\r\n', b'\n'))


if __name__ == '__main__':
    unittest.main()
