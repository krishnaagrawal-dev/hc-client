# Records docs/demo.gif with VHS (https://github.com/charmbracelet/vhs):
#   brew install vhs && npm run build && vhs docs/demo.tape
# Uses its own hc session (HC_SESSION=demo), so your real terminals stay out of it.

Output docs/demo.gif
Set Shell zsh
Set FontSize 15
Set Width 1100
Set Height 480
Set Padding 16
Set Theme "Catppuccin Mocha"
Set TypingSpeed 40ms

Hide
Type "export HC_SESSION=demo && hc server start >/dev/null && sh docs/demo-agents.sh && clear" Enter
Sleep 1s
Show

Type "node examples/board.ts" Enter
Sleep 5s
Ctrl+C
Type "hc send --force reviewer yes" Enter
Sleep 1s
Type "node examples/board.ts" Enter
Sleep 5s
Ctrl+C

Hide
Type "sh docs/demo-agents.sh stop && hc server stop >/dev/null" Enter
