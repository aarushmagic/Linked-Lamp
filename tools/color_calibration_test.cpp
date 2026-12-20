// Compile with a C++11 host compiler. Pass --lamp to run a mock pair over stdin.
#include "../firmware/color_calibration.h"
#include <assert.h>
#include <stdio.h>
#include <string>

struct MemoryStore {
  bool present = false, fail = false;
  int writes = 0, deletes = 0;
  ColorProfile data{};
  bool read(ColorProfile &p) { p = data; return present; }
  bool write(const ColorProfile &p) {
    if (fail) return false;
    data = p;
    ++writes;
    return present = true;
  }
  bool erase() {
    if (fail) return false;
    ++deletes;
    present = false;
    return true;
  }
};

static std::string encoded(const ColorProfile &p) {
  std::string out;
  for (const auto &plane : p.rgb) for (const auto &v : plane) for (auto c : v) {
    char pair[3];
    snprintf(pair, sizeof(pair), "%02x", c);
    out += pair;
  }
  return out;
}

static ColorProfile identity() {
  ColorProfile profile{};
  int slot = 0;
  for (int r = 0; r < 3; ++r) for (int g = 0; g < 3; ++g) for (int b = 0; b < 3; ++b) {
    if ((r != 2 && g != 2 && b != 2) || (r>0)+(g>0)+(b>0) < 2) continue;
    for (auto &plane : profile.rgb) {
      plane[slot][0] = static_cast<uint8_t>((255*r + 1)/2);
      plane[slot][1] = static_cast<uint8_t>((255*g + 1)/2);
      plane[slot][2] = static_cast<uint8_t>((255*b + 1)/2);
    }
    ++slot;
  }
  assert(slot == 16 && profile.valid());
  return profile;
}

static void checkProfile() {
  ColorProfile p = identity();
  for (int r = 0; r <= 255; r += 5) for (int g = 0; g <= 255; g += 5) for (int b = 0; b <= 255; b += 5) {
    float x = r/255.f, y = g/255.f, z = b/255.f;
    p.apply(x,y,z);
    assert(fabsf(x*255-r) < .501f && fabsf(y*255-g) < .501f && fabsf(z*255-b) < .501f);
  }
  p.rgb[0][15][0] = 128;
  p.rgb[1][15][0] = 64;
  for (int i = 1; i <= 255; ++i) {
    float level = i/255.f, r = level, g = level, b = level;
    p.apply(r,g,b);
    float expected = (128 - 64 * fmaxf(0,(i-90)/165.f)) / 255;
    assert(fabsf(r / level - expected) < .00001f && g == b && fabsf(g-level) < .00001f);
  }
}

static void checkSession() {
  ColorCalibration lamp;
  MemoryStore store;
  uint32_t now = 0;
  bool busy = false;
  auto send = [&](std::string s) { return lamp.command(s.data(), s.size(), false, now, busy, store); };
  ColorProfile p = identity();
  p.rgb[1][15][0] = 128;
  auto upload = "P1aabbcc03ffffff" + encoded(p);
  assert(send("Q1aabbcc00") == '0' && send("T2aabbcc00ffffff") == 0);
  assert(send("!1aabbcc000") == 0 && send("T1aabbcc00zzzzzz") == 'E');
  assert(send(upload) == 'L' && !lamp.active);
  busy = true;
  assert(send("T1aabbcc00ffffff") == 'B');
  busy = false;
  assert(send("T1aabbcc00ffffff") == '0' && lamp.active);
  assert(send("T111111100ff0000") == 'B' && send("D111111100") == 'B');
  assert(send("P1aabbcc03ffffff" + std::string(192,'0')) == 'E');
  assert(send(upload.substr(0,upload.size()-1)) == 'E');
  assert(send("S1aabbcc12") == 'L');
  assert(send(upload) == '0' && lamp.sample[0] < .51f);
  assert(send("F1aabbcc04ffffff") == '0' && lamp.sample[0] == 1);
  assert(send("V1aabbcc05ffffff") == '0' && lamp.sample[0] < .51f);
  assert(send("X1aabbcc06") == '0' && !lamp.active);
  assert(store.writes == 0 && store.deletes == 0 && send("S1aabbcc07") == 'L');
  for (int i = 0; i < 2; ++i) {
    send("T1aabbcc08ffffff");
    send(upload);
    assert(send("S1aabbcc09") == '1' && !lamp.active && store.writes == 1);
  }
  ColorCalibration reboot;
  reboot.load(store);
  assert(reboot.hasSaved);
  lamp = reboot;
  assert(send("C1aabbcc10" + encoded(p)) == '1');
  assert(send("C1aabbcc11" + encoded(identity())) == '0' && store.writes == 1);
  assert(send("C1aabbcc12") == 'E');
  assert(send("T1aabbcc10ffffff") == '1' && lamp.sample[0] == 1);
  assert(send("P1aabbcc11ffffff" + encoded(identity())) == '1' && lamp.sample[0] == 1);
  assert(send("R1aabbcc12ffffff") == '1' && lamp.sample[0] < .51f);
  store.fail = true;
  assert(send("S1aabbcc13") == 'E' && lamp.active && store.writes == 1);
  lamp.tick(119999, true);
  assert(lamp.active);
  lamp.tick(120000, true);
  assert(!lamp.active && lamp.hasSaved);
  assert(send("D1aabbcc14") == 'E' && lamp.hasSaved);
  store.fail = false;
  now = UINT32_MAX - 60000;
  send("T1aabbcc15ffffff");
  lamp.tick(60000,true);
  assert(!lamp.active && lamp.hasSaved);
  send("T1aabbcc16ffffff");
  lamp.tick(now,false);
  assert(!lamp.active && lamp.hasSaved && store.deletes == 0);
  assert(send("D1aabbcc17") == '0' && send("D1aabbcc18") == '0' && store.deletes == 1);
}

int main(int argc, char **argv) {
  checkProfile();
  checkSession();
  if (argc < 2 || strcmp(argv[1], "--lamp")) {
    puts("Color profile and lamp session checks passed");
    return 0;
  }
  ColorCalibration lamps[2];
  MemoryStore stores[2];
  char line[512];
  while (fgets(line, sizeof(line), stdin)) {
    size_t n = strcspn(line, "\r\n");
    for (int i = 0; i < 2; ++i) {
      char status = lamps[i].command(line, n, i == 1, 0, false, stores[i]);
      if (status) printf("!%.9s%c\n", line+1, status);
    }
    fflush(stdout);
  }
}
