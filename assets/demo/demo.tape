# The session in the README. Every command is real: an agent does the task, a model compiles it.
# Run it with: npm run demo:record   (needs vhs, ttyd, ffmpeg and a signed-in claude CLI)
# It writes frames. assets/demo/render.mjs puts them in the window and shortens the waits.
Output "frames/"

Set Shell "bash"
Set FontFamily "IBM Plex Mono"
Set FontSize 34
Set Width 1640
Set Height 980
Set Padding 24
Set Framerate 25
Set CursorBlink false
Set TypingSpeed 35ms
Set Theme { "name": "byrote", "black": "#111111", "red": "#E2382B", "green": "#2F3E9E", "yellow": "#D8581A", "blue": "#2F3E9E", "magenta": "#5B2D3F", "cyan": "#2F3E9E", "white": "#111111", "brightBlack": "#767676", "brightRed": "#E2382B", "brightGreen": "#2F3E9E", "brightYellow": "#D8581A", "brightBlue": "#2F3E9E", "brightMagenta": "#5B2D3F", "brightCyan": "#2F3E9E", "brightWhite": "#111111", "background": "#FFFFFF", "foreground": "#111111", "selection": "#E2E2DE", "cursor": "#111111" }

Hide
Type `source ./session.sh` Enter
Sleep 2s
Show

Type `byrote record payouts-to-sheet "$(cat task.txt)"`
Enter
Wait+Screen@90s /recorded 3 calls/
Sleep 1500ms

Type `clear; byrote compile payouts-to-sheet`
Enter
Wait+Screen@120s /Next: byrote verify/
Sleep 1500ms

Type `clear; byrote verify payouts-to-sheet`
Enter
Wait+Screen@60s /A person activates it/
Sleep 1500ms

Type `clear; byrote approve payouts-to-sheet --by ada`
Enter
Wait+Screen@30s /Activate/
Sleep 1500ms
Type `y`
Enter
Wait+Screen@30s /is active/
Sleep 1s

Type `clear; byrote run payouts-to-sheet`
Enter
Wait+Screen@30s /done in/
Sleep 1500ms

Type `clear; byrote receipt payouts-to-sheet`
Enter
Wait+Screen@30s /fig. 01/
Sleep 4s
