#pragma once
#include <functional>
#include <map>
#include <mutex>
#include <set>
#include <string>
#include <vector>

#include "audio.h"
#include "gfx.h"
#include "model.h"

// Buttons by position (SDL game controller names): A = bottom, B = right, X = left, Y = top.
// SUp..SRight: the left stick (separate from the D-pad: fast moves).
enum Btn { Up, Down, Left, Right, A, B, X, Y, L1, R1, L2, R2, Select, Start, L3, R3, Guide, SUp, SDown, SLeft, SRight, RSLeft, RSRight, RSUp, RSDown, BTN_COUNT };  // RS: right stick (Pads page)

enum Page { PTracks, PRoll, PPads, PSound, PMixer, PSong, PProject, PAGE_COUNT };

// A button in a button-bar row (the phone app's MPC-style buttons: an icon, a label, a light).
struct RowBtn {
  std::string label, icon;
  bool led = false, off = false;
  std::function<void()> press;
};

// A row in a list page (Song, Mixer, Sound, Project).
struct Row {
  std::string label, value;
  int kind = 0;  // 0 value (left/right), 1 action (A), 2 header, 3 toggle, 4 button bar (btns)
  std::vector<RowBtn> btns;
  std::function<void(int)> adjust;  // -1 / +1 (also big steps: -10 / +10 with L2 / R2)
  std::function<void()> press;
  std::function<void()> more;  // Y: options for this row
  std::string icon;
  Color swatch{0, 0, 0, 0};
  float meter = -1;  // 0..1 draws a bar under the value
  Color tint{0, 0, 0, 0};  // the status colour (value text, or label + icon for e.g. Delete)
  bool off = false;        // not available here: greyed out
};

// Freesound browser (Sound page): search with an on-screen keyboard, put a sound on a pad.
struct CloudSound { long id = 0; std::string name, user, license, preview; double duration = 0; };
struct Cloud {
  bool open = false;
  bool keyMode = false;        // typing the API key instead of a search
  bool inResults = false;      // focus: results list (else the keyboard)
  bool shift = false;
  std::string query, keyText, status;
  int kr = 1, kc = 0;          // keyboard cursor
  int sel = 0, page = 1, count = 0, licence = 0;  // licence filter: 0 any, 1 CC0, 2 no NonCommercial
  std::vector<CloudSound> results;
  bool busy = false;
  int pad = 0, trackIndex = 0;
};

struct Updater {
  std::mutex m;
  bool busy = false, quiet = true;
  int latest = 0, result = 0;
  int available = 0;          // newer build found (0 = none)
  unsigned lastCheck = 0, noticeUntil = 0;
  int noticed = 0;            // build already announced
  int autoTried = 0;          // build already installed by itself once (no retry loop)
  bool restartPending = false;  // an update is in: restart by itself once nothing is playing
  unsigned restartAt = 0;
  std::string status;
};

struct MenuItem { std::string label; std::function<void()> fn; std::string icon; };

struct App {
  Project p;
  Audio audio;
  std::string root;      // port folder (projects, samples, soundfonts)
  std::string projectFile;
  std::vector<Project> undo, redo;
  std::string lastKey;
  unsigned lastEditMs = 0;
  bool dirty = false;
  bool bleWaiting = false;  // a Bluetooth search runs: its results open as a menu
  unsigned dirtySince = 0;
  bool quit = false;
  bool swapAB = false;
  bool ledsOn = true, ledsFound = false;  // stick lights
  int uiH = 720;  // layout height: smaller = everything bigger (Project page: Screen size)
  float ledBright = 0.7f;
  bool ledTest = false;
  unsigned ledTestStart = 0;

  int page = PTracks;
  int track = 0;                       // selected track index
  std::map<std::string, int> padSel;   // selected pad per track id
  bool held[BTN_COUNT] = {};

  // Tracks page
  int tRow = 0, tStep = 0, tScroll = 0;
  std::set<std::string> tExpanded;  // Tracks page: tracks showing all their bars, one row each (SELECT + L3)
  bool expanded(const std::string &id) const { return tExpanded.count(id) > 0; }
  void toggleExpand();
  // Piano roll
  int rRow = 72, rStep = 0, rScrollX = 0, rTop = 84, gridIdx = 2;
  int rRowH = 26, rCols = 16;  // piano roll zoom: row height, steps across
  // List pages
  std::map<int, int> listSel, listScroll;
  std::map<int, int> listBtn;  // the button picked in a button-bar row (per page)
  // Pads page
  int padBank = 0;
  int velIdx = 1;  // Pads: soft / medium / hard
  bool padsCompact = false;
  int smpParam = 0;          // sample editor: 0 start, 1 end, 2 level, 3 tune (what - / + changes)
  int smpRow = 0, smpCol = 0;  // Pads page cursor (one cursor over every button and pad; see sampler.cpp)
  int padCols = 4;             // Pads page: pads per row (4 square, 8 wide)
  bool smpStrip = true;        // Pads page: the - / + touch strip is shown (not on the CubeXX: L2 / R2 instead)
  int degreeCursor = -1;       // drawPads: the chord pad the cursor is on (-1 none)
  bool degreeLit[8] = {};      // chord pads held from a MIDI controller's pads (lit on screen)
  bool soundSheet = false;     // Pads page (synth tracks): all the sound settings, full page (B closes)  // drawPads: no title line, fit the pads in a short area
  // Right stick: DJ filter on the selected track while held.
  bool sweeping = false;
  int sweepTrack = -1;
  Fx sweepSaved;
  float sweepX = 0, sweepY = 0;
  std::vector<unsigned> taps;  // R3 tap tempo
  // Sound page: pad shown for sample settings
  // Popup menu
  std::string menuTitle;
  std::vector<MenuItem> menu;
  int menuSel = 0;
  int menuFirst = 0;  // first menu row on screen (its shortcut buttons start there)
  int menuVisible = 8;  // rows on screen (a page, for BANK < / >)
  // File browser
  bool browsing = false;
  std::string browseDir, browseTitle;
  std::vector<std::string> browseExt;
  std::vector<std::pair<std::string, bool>> browseItems;  // name, is dir
  int browseSel = 0;
  std::function<void(const std::string &)> browsePick;
  Cloud cloud;
  // Chop editor (Sampler tracks): the selected pad's sample cut into slices on pads src, src+1…
  bool chopOpen = false;
  int chopSel = 0;        // selected slice
  int chopType = 0;       // 0 manual, 1 threshold, 2-4 regions 4 / 8 / 16
  int chopThresh = 50;    // threshold sensitivity 0-100
  bool chopZoom = false;  // false: whole sample, true: the selected slice
  // Live chop (Pads page, like the phone app): A hits the current pad, the next pad blinks,
  // R2 cuts a new slice there while it plays.
  bool liveChop = false;
  int livePad = -1;        // the pad playing (-1: none)
  unsigned liveMs = 0;     // when it started
  // Custom arpeggio editor: rows = held notes (1 = lowest), columns = steps
  bool arpEdit = false;
  int arpCol = 0, arpRow = 0;
  Updater upd;
  bool restart = false;
  std::function<std::vector<std::string>()> midiDevices;
  std::function<std::string()> midiLast;
  std::function<bool(int, int)> listTap;  // (pageId, Btn): a list tapped while shown on another page (Sound on Pads)
  std::function<void(int, bool)> virtualButton;  // (Btn, down): MIDI controllers pressing app buttons  // quit, then start the (updated) program again
  // Message shown for a moment
  std::string toast;
  unsigned toastUntil = 0;

  Track *cur();
  Pattern *pat();
  int &pad();  // selected pad of the current track

  // Every change goes through edit(): undo, engine, autosave. Changes with the same key in a
  // row (a knob being turned) are one undo step.
  void edit(const std::function<void(Project &)> &fn, const std::string &key = "");
  void doUndo();
  void doRedo();
  void say(const std::string &s);
  void openMenu(const std::string &title, std::vector<MenuItem> items);
  void openBrowser(const std::string &title, const std::string &dir, std::vector<std::string> ext, std::function<void(const std::string &)> pick);
  void scanBrowser();
  void save();
  bool load(const std::string &file);
  std::vector<std::string> projectFiles();
  void togglePlay();
  void toggleRecord();
  // Recording like an MPC: REC arms it, PLAY then starts it after the count-in.
  bool recArmed = false;
  int countLeft = 0;          // count-in clicks still to come (0 = not counting in)
  unsigned nextClickMs = 0;
  void tickCountIn();         // main loop
  // Recording in real time: notes land in the pattern as they're played (main loop).
  void pollRecording(bool finish = false);
  struct RecNote { int slot, pitch; float vel; double on; double place; bool placed = false; std::string track, pattern; double tick = 0; double off = -1; };
  std::vector<RecNote> recNotes;
  void selectTrack(int i);
  void focusRoll();
  void quickMenu();
  void tapTempo();
  void sweep(float x, float y);  // right stick, -1..1
};

extern const double GRIDS[5];
extern const char *GRID_NAMES[5];

// Pages
void drawTracks(App &a, int x, int y, int w, int h);
void inputTracks(App &a, Btn b);
void drawRoll(App &a, int x, int y, int w, int h);
void inputRoll(App &a, Btn b);
void rollKnobNames(bool shift, const char *out[8]);
void rollKnob(App &a, int k, int delta, bool shift);      // the MPK's knobs on the piano roll
void rollKnobValues(App &a, bool shift, std::string out[8]);  // what they show on the knob panel
// Slices of the selected pad's sample (chop.cpp), for the sample editor on the Pads page.
struct ChopView { int src = 0, n = 0, sel = 0; double frames = 0, end = 0; std::vector<double> marks; };
ChopView chopView(App &a);
void chopSplit(App &a);
void chopJoin(App &a);
void chopExtract(App &a);
void chopErase(App &a);
void chopPlay(App &a);
void chopNudge(App &a, int dir, bool end, bool fine = false);
void chopInto(App &a, int type);
bool chopCutAt(App &a, double frame);
bool chopDeleteSlice(App &a, int pad);  // a slice of several: joins the one before (slice 1: the next)
  // live chop: the selected pad ends at frame, the next pad starts there
  // 1 threshold, 2-4 regions 4 / 8 / 16
// The sample editor (sampler.cpp): the phone app's sampler screen, on the Pads page.
int drawSampler(App &a, int x, int y, int w, int h);    // tool rows, waveform, adjuster
void drawPadRow(App &a, int x, int y, int w, int h);    // LOAD / CHOP / NOTE ON / CHOKE / CLEAR
void drawPadGrid(App &a, int x, int y, int w, int h, int cols);  // the 16 pads, cols per row
void inputSampler(App &a, Btn b, bool down);            // Pads page buttons (sample tracks)
void inputSynthPage(App &a, Btn b, bool down);          // Pads page buttons (synth tracks)
int drawSynthTop(App &a, int x, int y, int w, int h);   // synth tracks: SCALE / CHORD / ARP / PROG + preset
void fastSampler(App &a, Btn b);                        // left stick on the Pads page
std::vector<std::pair<Btn, std::string>> samplerHints(App &a);
std::vector<std::pair<Btn, std::string>> synthHints(App &a);
// The Pads page cursor outline (yellow; a deeper yellow on the light theme so it shows on white).
inline Color cursorColor() { return C::isLight() ? hex("#e6b800") : hex("#ffd60a"); }
void cubexxPatchPrompt(App &a);  // CubeXX: offer the USB patch on the first start of a new build
bool cubexxPatchNew(App &a);     // CubeXX: this package has a patch that isn't installed / is newer
void cubexxPatchAsk(App &a, std::function<void()> then);  // ask to install / update it
void drawPads(App &a, int x, int y, int w, int h);
void openChop(App &a);
void drawChop(App &a, int x, int y, int w, int h);
void inputChop(App &a, Btn b);
void drawArpEdit(App &a, int x, int y, int w, int h);
void inputArpEdit(App &a, Btn b);
void inputPads(App &a, Btn b, bool down);
std::vector<Row> songRows(App &a);
std::vector<Row> mixerRows(App &a);
std::vector<Row> soundRows(App &a);
std::vector<Row> projectRows(App &a);
void drawSoundHeader(App &a, int x, int y, int w, int h);  // waveform / keyboard above the list
int soundHeaderHeight(App &a);
void drawMixerStrips(App &a, int x, int y, int w, int h);

// A controller button drawn by position (D-pad arm, or a dot of the face-button diamond).
int buttonWidth(Btn b, int size);  // drawButton's width
void drawButton(Btn b, int cx, int cy, int size, Color c);

// Updates (update.cpp)
int buildNumber();
void checkUpdate(App &a, bool quiet);
void installUpdate(App &a);
void pollUpdate(App &a);
void blePoll(App &a);  // Bluetooth MIDI: a search ended, show what it found
void bleMenu(App &a);

// Freesound
void openCloud(App &a);
void drawCloud(App &a, int x, int y, int w, int h);
void inputCloud(App &a, Btn b);
void pollCloud(App &a);  // main loop: applies finished searches / downloads

// Shared list page
void drawList(App &a, int pageId, const std::vector<Row> &rows, int x, int y, int w, int h);
void inputList(App &a, int pageId, const std::vector<Row> &rows, Btn b);

// Melodic tracks: the 8 buttons play scale degrees from the track's octave.
std::vector<int> degreeNotes(const Track &t, int degree);
std::string degreeLabel(const Track &t, int degree);
std::string degreeRoman(const Track &t, int degree);  // progression numeral ("" = none)
std::vector<int> chordNotes(const Track &t, int rootPitch);  // the track's chord type on one note
std::string chordName(const std::vector<int> &notes);
