#pragma once

#include <stdint.h>
#include <string.h>
#include <math.h>

// Each normalized RGB color lies on a face of the unit cube (one channel is 1).
// Sample the 0, 1/2, 1 grid on those three faces. The three single-LED corners
// are fixed, so each brightness plane needs just 16 RGB triplets.
struct ColorProfile {
  uint8_t rgb[2][16][3];

  bool valid() const {
    for (const auto &plane : rgb)
      for (const auto &v : plane)
        if (v[0] != 255 && v[1] != 255 && v[2] != 255) return false;
    return true;
  }

  void apply(float &r, float &g, float &b) const {
    const float peak = fmaxf(r, fmaxf(g, b));
    if (peak <= 0) return;
    // Index = 9*red + 3*green + blue. Negative entries are fixed or interior.
    static const int8_t slots[] = {
      -1,-1,-1, -1,-1, 0, -1, 1, 2,
      -1,-1, 3, -1,-1, 4,  5, 6, 7,
      -1, 8, 9, 10,11,12, 13,14,15
    };
    const float v[] = {r, g, b};
    const int fixed = r == peak ? 0 : g == peak ? 1 : 2;
    const int x = (fixed + 1) % 3, y = (fixed + 2) % 3;
    const int stride[] = {9, 3, 1};
    const float u = 2 * fmaxf(0, v[x]) / peak, w = 2 * fmaxf(0, v[y]) / peak;
    const int i = u >= 1, j = w >= 1;
    const int base = 2 * stride[fixed] + i * stride[x] + j * stride[y];
    // Blend color corrections at 90/255 and 255/255, clamping at the dim end.
    const float blend = fminf(1, fmaxf(0, (peak * 255 - 90) / 165));
    float out[3] = {};
    for (int a = 0; a <= 1; ++a) {
      for (int d = 0; d <= 1; ++d) {
        const float weight = (a ? u-i : 1-u+i) * (d ? w-j : 1-w+j);
        const int slot = slots[base + a * stride[x] + d * stride[y]];
        if (slot < 0) {
          out[fixed] += weight * 255;
        } else {
          for (int c = 0; c < 3; ++c) {
            const float lo = rgb[0][slot][c];
            out[c] += weight * (lo + blend * (rgb[1][slot][c] - lo));
          }
        }
      }
    }
    // Preserve the requested peak even when the dominant channel changes.
    const float scale = peak / fmaxf(out[0], fmaxf(out[1], out[2]));
    r = out[0] * scale;
    g = out[1] * scale;
    b = out[2] * scale;
  }
};
static_assert(sizeof(ColorProfile) == 96, "Unexpected color profile layout");

// One non-retained topic per side. Request = opcode, lamp (1/2), six hex
// session digits, two hex request digits, then optional RGB and profile hex.
// Replies echo the address and request ID, never the RGB or profile.
class ColorCalibration {
  ColorProfile saved{}, trial{};
  char owner[6]{};
  uint32_t lastCommand = 0;
  bool hasTrial = false;

  static int digit(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    return -1;
  }

  static bool decode(const char *s, uint8_t *out, size_t count) {
    while (count--) {
      int high = digit(*s++), low = digit(*s++);
      if (high < 0 || low < 0) return false;
      *out++ = static_cast<uint8_t>(high * 16 + low);
    }
    return true;
  }

public:
  bool hasSaved = false;
  bool active = false;
  bool redraw = false;
  float sample[3]{};

  template<class Store>
  void load(Store &store) {
    hasSaved = store.read(saved) && saved.valid();
  }

  void correct(float &r, float &g, float &b) const {
    if (hasSaved) saved.apply(r, g, b);
  }

  void stop() {
    if (active) redraw = true;
    active = hasTrial = false;
  }

  void tick(uint32_t now, bool available) {
    if (active && (!available || now - lastCommand >= 120000UL)) stop();
  }

  template<class Store>
  char command(const char *p, size_t n, bool secondary, uint32_t now, bool busy, Store &store) {
    if (n < 10 || p[0] == '!' || p[1] != (secondary ? '2' : '1')) return 0;
    for (int i = 2; i < 10; ++i) if (digit(p[i]) < 0) return 0;
    const char op = p[0];
    // On a lost save acknowledgement the browser can check the exact result
    // even after a reboot. This read-only check never resends a save command.
    if (op == 'C') {
      ColorProfile expected;
      if (n != 10 + 2 * sizeof(expected) ||
          !decode(p + 10, reinterpret_cast<uint8_t*>(&expected), sizeof(expected))) return 'E';
      return hasSaved && !memcmp(&saved, &expected, sizeof(saved)) ? '1' : '0';
    }
    const bool color = op == 'T' || op == 'P' || op == 'V' || op == 'F' || op == 'R';
    if (!color && op != 'Q' && op != 'S' && op != 'X' && op != 'D') return 0;
    if (n != 10 + (color ? 6 : 0) + (op == 'P' ? 2 * sizeof(trial) : 0)) return 'E';
    tick(now, !busy);
    if (op == 'Q') return hasSaved ? '1' : '0';
    if (active && memcmp(owner, p + 2, sizeof(owner))) return 'B';
    if (op == 'D') {
      if (active) return 'B';
      if (hasSaved && !store.erase()) return 'E';
      if (hasSaved) redraw = true;
      hasSaved = false;
    } else if (op == 'X') {
      stop();
    } else if (op == 'S') {
      if (!active || !hasTrial) return 'L';
      if (!hasSaved || memcmp(&saved, &trial, sizeof(saved))) {
        if (!store.write(trial)) return 'E';
        saved = trial;
        hasSaved = true;
      }
      stop();
    } else {
      if (busy) return 'B';
      if (!active && op != 'T') return 'L';
      if (op == 'V' && !hasTrial) return 'L';
      uint8_t bytes[3];
      if (!decode(p + 10, bytes, sizeof(bytes))) return 'E';
      if (op == 'P') {
        ColorProfile next;
        if (!decode(p + 16, reinterpret_cast<uint8_t*>(&next), sizeof(next)) || !next.valid()) return 'E';
        trial = next;
        hasTrial = true;
      }
      if (op == 'T') hasTrial = false;
      memcpy(owner, p + 2, sizeof(owner));
      lastCommand = now;
      active = redraw = true;
      for (int c = 0; c < 3; ++c) sample[c] = bytes[c] / 255.0f;
      if (op == 'P' || op == 'V') trial.apply(sample[0], sample[1], sample[2]);
      if (op == 'R') correct(sample[0], sample[1], sample[2]);
      // T (test) and F (compare factory) bypass both profiles.
    }
    return hasSaved ? '1' : '0';
  }
};
