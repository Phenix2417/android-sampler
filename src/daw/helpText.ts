// What help mode says about each element (keyed by the help key the element registers).
export const HELP: Record<string, { title: string; text: string }> = {
  // ---- app ----
  'Tab Tracks': { title: 'Tracks', text: 'All tracks of the current pattern, one lane each. Tap a part to select its track, double-tap to open it in the piano roll.' },
  'Tab Piano roll': { title: 'Piano roll', text: 'Edit the notes of the selected track in this pattern. Tap to add a note, drag to move or stretch it, tap a note for its settings.' },
  'Tab Instrument': { title: 'Instrument', text: 'The selected track’s sound: pads for Drums and Sampler tracks, knobs for synths, recording for audio tracks.' },
  'Tab Mixer': { title: 'Mixer', text: 'Volume, pan, mute and solo for every track, and the selected track’s effects (filter, delay, reverb).' },
  'Tab Song': { title: 'Song', text: 'Chain patterns into a song, each step with a repeat count. Turn SONG on in the transport bar to play it.' },
  'Help': { title: 'Help', text: 'Help mode is on: tap anything to see what it does. Tap ? again to go back to playing.' },
  'Zoom in': { title: 'Zoom in', text: 'Shows less time across the screen, so you can place things more precisely.' },
  'Zoom out': { title: 'Zoom out', text: 'Shows more time across the screen.' },
  'Enlarge': { title: 'Full screen', text: 'Hides the tabs and page toolbars to give the page more room. The transport bar stays. Tap again to bring everything back.' },
  'Ruler': { title: 'Ruler', text: 'Bars and beats of the pattern. Tap or drag to move the playhead. With loop on, the yellow selection is the loop: drag its two ends to change it.' },

  // ---- transport ----
  Stop: { title: 'Stop', text: 'Stops playback or recording (and any sample preview). Double-press to also cut every sound still ringing.' },
  Play: { title: 'Play', text: 'Plays from the beginning (also while playing). Long-press to continue from where the playhead is.' },
  Record: { title: 'Record', text: 'Records what you play on the pads or keys into the pattern (audio tracks record sound). Press again to stop.' },
  'Pattern / Song': { title: 'PAT / SONG', text: 'PAT loops the current pattern. SONG plays the patterns in the order set on the Song page.' },
  Position: { title: 'Position', text: 'Where the playhead is: bar . beat . sixteenth.' },
  Tempo: { title: 'Tempo (BPM)', text: 'Beats per minute. Slide up or down on it to change the tempo.' },
  Loop: { title: 'Loop', text: 'Shows or hides the loop selection on the ruler. While shown, playback loops between its two ends.' },
  Metronome: { title: 'Metronome', text: 'Turns the click on or off while playing and recording.' },
  Undo: { title: 'Undo', text: 'Takes back the last change.' },
  Redo: { title: 'Redo', text: 'Puts back a change you undid.' },

  // ---- pages (shown when a tap lands on no specific control) ----
  'Page Tracks': { title: 'Tracks page', text: 'Each row is a track; its lane shows the track’s part in this pattern. Use the pencil/eraser tools and the bar − / + at the bottom.' },
  'Page Piano roll': { title: 'Piano roll', text: 'Rows are notes (or pads), columns are time. Tap to add a note, drag it to move, drag its right edge to stretch.' },
  'Page Instrument': { title: 'Instrument page', text: 'The selected track’s sound and controls.' },
  'Page Mixer': { title: 'Mixer page', text: 'Faders set each track’s volume, the knob its pan; M mutes, S solos. Tap a strip to edit its effects.' },
  'Page Song': { title: 'Song page', text: 'Steps play top to bottom. Tap a step’s pattern to change it, use − / + to set its repeats, + Step to add one.' },

  // ---- tracks page ----
  Patterns: { title: 'Patterns', text: 'Pick, add, rename or delete patterns. Each pattern holds its own parts for every track.' },
  'Add track': { title: 'Add track', text: 'Adds a Drums, Sampler, Synth or Audio track.' },
  'Track header': { title: 'Track', text: 'Tap to select the track. M mutes it, S solos it.' },

  // ---- sampler / drums ----
  'Strip: start': { title: 'Start', text: 'Puts the touch strip on the Start point (S): slide on the strip to move it. On a Sampler it’s the selected slice’s start.' },
  'Strip: end': { title: 'End', text: 'Puts the touch strip on the End point (E): slide on the strip to move it. On a Sampler it’s the selected slice’s end.' },
  'Strip: level': { title: 'Level', text: 'Puts the touch strip on the pad’s volume. Double-tap the value above the waveform to reset it.' },
  'Strip: tune': { title: 'Tune', text: 'Puts the touch strip on the pad’s pitch, in semitones (−24…+24). The clock button below it is TIME LOCK.' },
  'Time lock': { title: 'Time lock', text: 'When on, changing Tune keeps the pad’s original length (the sound is time-stretched) instead of speeding up or slowing down.' },
  'Fit whole sample': { title: 'Fit', text: 'Zooms the waveform out to show the whole sample.' },
  'Zoom to trim': { title: 'Zoom to trim', text: 'Zooms the waveform to exactly Start → End.' },
  'Zoom to slice': { title: 'Zoom to slice', text: 'Zooms the waveform to exactly the selected slice.' },
  'Touch strip': { title: 'Touch strip', text: 'Works like a trackpad for the selected tool: slide to change the value from where it is. Tap − / + at the ends to zoom the waveform.' },
  Screen: { title: 'Waveform', text: 'The selected pad’s sound. Tap it to play the pad; slide to move the view when zoomed in. Double-tap the value at the top right to reset it.' },
  Pads: { title: 'Pads', text: 'Tap to play. Pads with a sound glow in their color. On a Sampler: hit the last slice and, while it plays, the flashing NEXT pad to add a slice there. Tap an empty pad to select it for LOAD.' },
  'Chop type': { title: 'Chop type', text: 'Tap to cycle Manual, Threshold, Regions 4/8/16. Threshold and Regions slice the sample automatically; long-press Threshold to set it on the strip.' },
  Split: { title: 'Split', text: 'Cuts the selected slice in half, making two slices.' },
  Merge: { title: 'Merge', text: 'Joins the selected slice to the one before it.' },
  Extract: { title: 'Extract', text: 'Copies the selected slice to the first empty pad as its own sample. The chop stays as it is.' },
  Erase: { title: 'Erase', text: 'While lit, tapping a slice pad removes that slice (it joins the one before).' },
  LOAD: { title: 'Load', text: 'Loads an audio file onto the selected pad.' },
  'SAMPLE EDIT': { title: 'Sample edit', text: 'Opens the trim editor for the selected pad.' },
  EDIT: { title: 'Sample edit', text: 'Opens the trim editor for the selected pad.' },
  'NOTE ON': { title: 'Note on', text: 'When lit, the pad plays only while you hold it. Off: a tap plays the whole sound (one-shot).' },
  CHOKE: { title: 'Choke', text: 'Pads with CHOKE on cut each other off, like open and closed hi-hats. A pad always cuts its own previous hit.' },
  CLEAR: { title: 'Clear', text: 'Drums: empties the selected pad. Sampler: removes the selected sample’s slices (the sample stays).' },
  KIT: { title: 'Kit', text: 'Loads the built-in drum kit onto the pads.' },
};
