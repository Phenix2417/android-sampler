#pragma once
// Bluetooth (BLE) MIDI keyboards, such as the LUMI Keys. Nothing searches by itself: the Project
// page's "Search nearby" looks for 10 s. A keyboard you connect is saved and connects again by
// itself (by address, no search) the next times.
//   Android: Android's own Bluetooth MIDI (GrooveboxActivity.java).
//   CubeXX / Linux: bluetoothctl (BlueZ) connects it; BlueZ's MIDI plugin then shows it as an
//   ALSA sequencer client, which midi.cpp reads (bleSeqPoll).
#include <string>
#include <vector>

struct BleDevice { std::string addr, name; bool connected = false, saved = false; };
enum { BLE_IDLE = 0, BLE_SEARCHING = 1, BLE_OFF = 2, BLE_DENIED = 3, BLE_NONE = 4 };

void bleStart(const std::string &home);  // reconnects saved keyboards from now on
void bleSearch();                        // 10 s
int bleState();                          // BLE_*
std::vector<BleDevice> bleList();        // found + saved
void bleConnect(const std::string &addr);
void bleForget(const std::string &addr);  // disconnect and stop connecting by itself

#ifndef __ANDROID__
// MIDI thread (Linux): Bluetooth keyboards' bytes, each as a pipe ("ble:<name>"), like Android's.
struct BleSeqDevice { std::string name; int fd; int out; };  // out: a handle for bleSeqSend
void bleSeqSend(int out, const unsigned char *data, int n);  // to the keyboard (key lights)
std::vector<BleSeqDevice> bleSeqTakeNew();
void bleSeqPoll();  // moves waiting sequencer events into the pipes
#endif
