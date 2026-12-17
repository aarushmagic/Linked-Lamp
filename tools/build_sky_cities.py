"""Build static Living Sky search files. Run with a folder containing
cities1000.zip, admin1CodesASCII.txt and countryInfo.txt from
https://download.geonames.org/export/dump/ (GeoNames, CC BY 4.0).
"""
import io
import json
from pathlib import Path
import string
import sys
import unicodedata
from zipfile import ZipFile


def rows(path):
    with path.open(encoding="utf-8") as data:
        for line in data:
            if not line.startswith("#") and line.strip():
                yield line.rstrip("\n").split("\t")


def initial(name):
    folded = unicodedata.normalize("NFKD", name.lower())
    first = next((ch for ch in folded if ch.isalnum()), "")
    return first if first in string.ascii_lowercase else "other"


def build(source):
    target = Path(__file__).resolve().parents[1] / "docs" / "my" / "cities"
    target.mkdir(exist_ok=True)
    countries = {row[0]: row[4] for row in rows(source / "countryInfo.txt")}
    regions = {row[0]: row[1] for row in rows(source / "admin1CodesASCII.txt")}
    shards = {key: [] for key in [*string.ascii_lowercase, "other"]}
    with ZipFile(source / "cities1000.zip") as archive:
        for line in io.TextIOWrapper(archive.open("cities1000.txt"), encoding="utf-8"):
            fields = line.split("\t")
            name, ascii_name = fields[1:3]
            area = fields[8] + "." + fields[10]
            city = [name, area, round(float(fields[4]), 3), round(float(fields[5]), 3)]
            if ascii_name and name != ascii_name:
                city.append(ascii_name)
            for key in {initial(name), initial(ascii_name or name)}:
                shards[key].append((int(fields[14]), city))

    for key, items in shards.items():
        # Order by population so prefix results don't need a client-side sort.
        cities = [city for _, city in sorted(items, reverse=True)]
        areas = {}
        for _, code, *_ in cities:
            country = countries[code[:2]]
            region = regions.get(code)
            areas[code] = f"{region}, {country}" if region and region != country else country
        data = json.dumps(dict(areas=areas, cities=cities), ensure_ascii=False, separators=(",", ":"))
        (target / f"{key}.json").write_text(data + "\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    build(Path(sys.argv[1]))
