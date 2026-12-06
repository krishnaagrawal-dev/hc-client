# Records docs/demo.gif with VHS (https://github.com/charmbracelet/vhs):
#   brew install vhs && npm run build && vhs docs/demo.tape
# Starts three fake agents in hc, shows the live board, then answers the blocked one.

Output docs/demo.gif
Set Shell zsh
Set FontSize 15
Set Width 1100
Set Height 520
Set Padding 16
Set Theme "Catppuccin Mocha"
Set TypingSpeed 35ms

Hide
Type "export E=$(printf '\\033') && clear" Enter
Type `hc run --bg --name tests "printf \"$E]7501;state=working$E\\\\\"; sleep 4; printf \"$E]7501;state=done$E\\\\\"; sleep 60"` Enter
Type `hc run --bg --name reviewer "sleep 2; printf \"$E]7501;state=blocked:msg=Allow git push?$E\\\\\"; read a; printf \"$E]7501;state=working$E\\\\\"; sleep 60"` Enter
Type `hc run --bg --name docs "printf \"$E]7501;state=idle$E\\\\\"; sleep 60"` Enter
Type "clear" Enter
Show

Type "node examples/board.ts" Enter
Sleep 6s
Hide
Ctrl+C
Type "hc send reviewer --force yes && clear" Enter
Show
Type "node examples/board.ts" Enter
Sleep 3s
Ctrl+C
Hide
Type "hc kill tests reviewer docs" Enter
