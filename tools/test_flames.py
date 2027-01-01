"""Run python tools/test_flames.py after building the Flames CAD and downloads."""
import unittest
from zipfile import ZipFile

import numpy as np
from OCP.BRep import BRep_Tool
from OCP.BRepAlgoAPI import BRepAlgoAPI_Common
from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeFace, BRepBuilderAPI_Transform
from OCP.BRepGProp import BRepGProp
from OCP.BRepPrimAPI import BRepPrimAPI_MakePrism
from OCP.GProp import GProp_GProps
from OCP.gp import gp_Ax1, gp_Dir, gp_Pnt, gp_Trsf, gp_Vec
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


class FlameTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.bases = {}
        for hw, folder, mount in [('pcb', PCB, 'M2.5'), ('neopixel', NEO, 'Spokes')]:
            path, = FLAMES.glob(f'*Base ({mount}).step')
            standard, = folder.glob(f'*Base ({mount}).step')
            cls.bases[hw] = path, read(path), read(standard)

    def test_hardware_unchanged(self):
        # Clip off the new exterior. The faces of the resulting solid include
        # the ports, sensor pocket, board mounts, ring seat and locating lip.
        floor = BRepBuilderAPI_MakeFace(polygon(hexagon(44.934282891114, -4))).Face()
        envelope = BRepPrimAPI_MakePrism(floor, gp_Vec(0, 0, 37)).Shape()
        for hw, (_, base, original) in self.bases.items():
            with self.subTest(hardware=hw):
                core = solid(BRepAlgoAPI_Common(base, envelope).Shape())
                np.testing.assert_array_equal(vertices(core), vertices(original))
                self.assertEqual(face_properties(core), face_properties(original))

    def test_socket_and_downloads(self):
        flip = gp_Trsf()
        flip.SetRotation(gp_Ax1(gp_Pnt(), gp_Dir(1, 0, 0)), np.pi)
        flip.SetTranslationPart(gp_Vec(0, 0, 28.242 + 180))
        for name in FLAME_NAMES:
            path = FLAMES / f'{name} - Diffuser.step'
            shade = read(path)
            points = vertices(shade)
            self.assertEqual((points[:, 2].min(), points[:, 2].max()), (0, 180))
            # Both ends of the straight 4 mm band must match the Standard
            # socket. The 0.40 mm wall sits outside the nominal clearance.
            for z in (176, 180):
                expected = [hexagon(flat, z) for flat in (44.5012596571347, 44.9012596571347)]
                ring = np.unique(np.round(np.vstack(expected), 7), axis=0)
                np.testing.assert_allclose(points[points[:, 2] == z], ring, atol=1e-6, rtol=0)
            seated = BRepBuilderAPI_Transform(shade, flip).Shape()
            for hw, (base_path, base, _) in self.bases.items():
                with self.subTest(design=name, hardware=hw):
                    overlap = BRepAlgoAPI_Common(base, seated)
                    self.assertTrue(overlap.IsDone())
                    self.assertFalse(list(parts(overlap.Shape(), TopAbs_SOLID)))
                    with ZipFile(OUT / f'linked-lamp-{name.lower()}-{hw}.zip') as archive:
                        self.assertCountEqual(archive.namelist(), [base_path.name, path.name])
                        for file in (base_path, path):
                            # Git can convert STEP line endings on Windows checkout.
                            packed = archive.read(file.name).replace(b'\r\n', b'\n')
                            self.assertEqual(packed, file.read_bytes().replace(b'\r\n', b'\n'))


if __name__ == '__main__':
    unittest.main()
