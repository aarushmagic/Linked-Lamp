"""Refresh the ESP32 CA bundle using certifi's Mozilla roots.

Run with Python, certifi and cryptography when updating trusted roots. The
generated binary is checked in so PlatformIO builds need no Python extras.
"""
import struct
from pathlib import Path

import certifi
from cryptography import x509
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat


def bundle():
    certificates = x509.load_pem_x509_certificates(Path(certifi.where()).read_bytes())
    entries = {}
    for cert in certificates:
        name = cert.subject.public_bytes()
        key = cert.public_key().public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)
        if entries.setdefault(name, key) != key:
            raise ValueError(f"Ambiguous CA subject {cert.subject}")
    # Arduino-ESP32 searches this big-endian table by DER subject.
    data = bytearray(struct.pack(">H", len(entries)))
    for name, key in sorted(entries.items()):
        data.extend(struct.pack(">HH", len(name), len(key)) + name + key)
    return data


if __name__ == "__main__":
    target = Path(__file__).resolve().parents[1] / "firmware" / "ota_roots.bin"
    target.write_bytes(bundle())
