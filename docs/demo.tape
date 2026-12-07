# Records docs/demo.gif with VHS (https://github.com/charmbracelet/vhs):
#   brew install vhs && npm run build && vhs docs/demo.tape
# Uses its own hc session (HC_SESSION=demo), so your real terminals stay out of it.

Output docs/demo.gif
Set Shell zsh
Set FontSize 15
Set Width 960
Set Height 300
Set Padding 16
Set Theme "Catppuccin Mocha"
Set TypingSpeed 35ms
Set PlaybackSpeed 0.8

Hide
Type "setopt interactivecomments && export HC_SESSION=demo && hc server start >/dev/null && sh docs/demo-agents.sh && clear" Enter
Sleep 1s
Show

Type "# Three coding agents are running in herdr-core. Does any of them need me?" Enter
Sleep 1.5s
Type "node examples/board.ts" Enter
Sleep 7s
Ctrl+C
Sleep 500ms

Type "# 'reviewer' is blocked on a question. Answer it without switching panes:" Enter
Sleep 1.5s
Type "hc send --force reviewer yes" Enter
Sleep 2s
Type "node examples/board.ts" Enter
Sleep 5s
Ctrl+C
Sleep 500ms

Type "# Live status from hc events, via @krishnaagrawal-dev/hc-client. No polling." Enter
Sleep 3s

Hide
Type "sh docs/demo-agents.sh stop && hc server stop >/dev/null" Enter
