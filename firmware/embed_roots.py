"""Expose the shared binary CA bundle in flash with a path-independent symbol."""
from pathlib import Path

Import("env")
roots = (Path(env.subst("$PROJECT_DIR")).parent / "ota_roots.bin").read_bytes()
out = Path(env.subst("$BUILD_DIR")) / "ota_roots.h"
out.parent.mkdir(parents=True, exist_ok=True)
rows = [",".join(map(str, roots[i:i + 32])) for i in range(0, len(roots), 32)]
header = "static const uint8_t otaRoots[] = {\n" + ",\n".join(rows) + "\n};\n"
if not out.exists() or out.read_text() != header:
    out.write_text(header)
env.Append(CPPPATH=[str(out.parent)])
