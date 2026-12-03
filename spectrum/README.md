# Spectrum

A small Windows audio player for WAV, MP3 and FLAC. C++17, Win32 UI, no third-party libraries.

## Build

    build.bat

Needs Visual Studio 2022 (or Build Tools) with "Desktop development with C++".
Produces `spectrum.exe`, with the C++ runtime linked statically. Intermediate files go in `build\`.

## Run

    spectrum.exe [music-folder]

Or use **File > Open folder**, or drop a folder on the window (other than on the playlist). The last folder and settings are
remembered in `HKCU\Software\Spectrum`.

- **Folders / Artists / Albums / Genres / Years** tabs choose how the tree is organised.
  Selecting a node lists every track beneath it.
- Double-click or press Enter on a track to play. The listed tracks become the play queue.
- Click a column header to sort.
- **Search** (right of the menu row, `Ctrl+F`) filters as you type. Every word must appear in a
  track's tags or file name. It narrows the tree, the track list and the playlist view; Enter
  or Down jumps to the results and Esc clears it. Playing a result queues the filtered list.
- **Playlist** tab: add tracks by right-clicking them (or a folder/artist/album in the tree)
  and choosing **Add to playlist**, or select and press Insert. Click and drag across rows to
  select several (Ctrl and Shift work too), then right-click **Remove selected** or press Delete.
  **Reorder** by dragging from an already-selected row (a line shows where they will land;
  Escape cancels), or with Alt+Up / Alt+Down. Dragging from an unselected row selects.
  **Sort** by clicking a column header, which reorders the playlist itself. **Drop** files or
  folders from Explorer onto the playlist (at that position) or onto its tab (at the end).
  While the playlist has tracks, Play, Next, Previous and automatic advance follow it, and
  double-clicking a library track adds it (if missing) and plays it there. The playlist is
  saved to `%APPDATA%\Spectrum\playlist.m3u8`.
- **View > Track notifications** (on by default) pops up a small notice at the bottom right
  of the primary screen when a new track starts while another program is active. Click it to
  return to Spectrum, or right-click to dismiss. It stays quiet during presentations and exclusive full-screen games.
- **Album art** comes from a picture embedded in the file, else from an image in its folder
  (`cover`, `folder`, `front`, `album`, Windows Media Player's `AlbumArt*` files, or any other
  image). Nothing is downloaded. It appears above the folder tree while the playing track has a
  picture (drag the separator under it to resize), in track notifications and large in fullscreen.
- The **Covers** tab browses albums by their artwork. Select one to list its tracks below;
  double-click or press Enter to play it, or right-click to add it to the playlist. Drag the
  separator to resize the two panes.
- **Shuffle** plays every queued track once per pass, in random order.
- **Repeat** cycles through off, one (replay the current track; Next still skips) and all
  (loop the queue; combined with shuffle, each pass is reshuffled).
- The app always opens in the library view; your ticked visualisations are remembered.
- The **View** menu switches the main area between the **Library** (tree and track list) and
  the **Visualiser**. **Fullscreen** covers the current monitor and keeps the display awake
  while playing.
- Four visualisations, ticked on and off in the **View** menu. Any combination can be shown
  together (at least one stays ticked): stereo takes a column on the right and the others
  stack beside it.
  - **Spectrum**: a curve of the mono mix in true dBFS (0 to -96) on a logarithmic 20 Hz to
    20 kHz axis, from an 8192-point FFT, with a faint held-peak line. Hover for the frequency,
    level and peak under the pointer. Pausing freezes the curve for inspection.
  - **Waveform**: a 30 ms oscilloscope trace, triggered on a rising zero crossing.
  - **Mel spectrogram**: the last 8 seconds scrolling right to left, 128 mel bands from
    30 Hz to 16 kHz, brighter meaning louder. Hover for the frequency, level and how long ago.
  - **Stereo**: a vectorscope (mono is vertical, anti-phase horizontal, a single channel
    diagonal), left/right RMS meters with held peaks (green, turning red above -12 dBFS), and a phase correlation bar.
- **File** holds Open folder, Rescan and Exit; **Help > About** shows the credits.

Hovering over or adjusting the volume slider shows the level as a percentage.

| Key | Action |
|---|---|
| Space | Play / pause |
| Ctrl+Left / Ctrl+Right | Previous / next |
| Ctrl+S | Stop |
| Insert (library list) | Add selected tracks to the playlist |
| Delete (playlist) | Remove selected tracks |
| Alt+Up / Alt+Down (playlist) | Move selected tracks |
| Ctrl+A (either list) | Select all |
| Ctrl+H | Shuffle on / off |
| Ctrl+R | Repeat: off, one, all |
| V or F9 | Switch between library and visualiser (from fullscreen: back to the library) |
| Ctrl+1 to Ctrl+4 | Tick / untick spectrum, waveform, mel spectrogram, stereo |
| F8 | Show just the next visualisation |
| F11, or double-click the visualiser | Fullscreen visualiser |
| Esc | Leave fullscreen |
| Ctrl+F | Search |
| Alt+F / Alt+V / Alt+H, F10 | Open a menu |
| Ctrl+O | Open folder |
| F5 | Rescan |

Keyboard media keys work while the window has focus.

## Source layout

| File | Contents |
|---|---|
| `src/main.cpp` | Window and controls |
| `src/player.cpp` | Decoding (Media Foundation) and output (waveOut) |
| `src/library.cpp` | Recursive scan and browse trees |
| `src/playorder.cpp` | Shuffle and repeat ordering |
| `src/audiotap.cpp` | Copy of the audible samples, for the visualiser |
| `src/fft.cpp` | Windowed FFT |
| `src/spectrum.cpp` | Spectrum curve analysis |
| `src/melspectrogram.cpp` | Mel filter bank and scrolling history |
| `src/stereometer.cpp` | Stereo levels and correlation |
| `src/visualiser.cpp` | Visualiser window and drawing |
| `src/art.cpp` | Finding, decoding and caching artwork |
| `src/covers.cpp` | Cover panel and cover grid |
| `src/toast.cpp` | New-track notification window |
| `src/menubar.cpp` | Menu row that can share space with the search box |
| `src/playlist.cpp` | Saving and loading the playlist |
| `src/dragselect.cpp` | Click-and-drag row selection |
| `src/tags.cpp` | ID3v1/v2, FLAC Vorbis comments, WAV INFO, durations |

## Notes

- Windows "N" editions need the Media Feature Pack for decoding.
- Seeking in some FLAC files requires decoding from the start up to the target,
  so it can lag slightly on very long tracks.
- Junctions and symlinked directories are not followed.
