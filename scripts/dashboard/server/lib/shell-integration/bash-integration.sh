# bash-integration.sh -- OSC 133/633 markers for terminal-shell-integration.js (bash >= 5.1).
# Launched as: bash --init-file <this file> -i. --init-file skips the rc files, so they are
# sourced first and the hooks installed LAST (nothing the profile sets can displace them).
# Emits: 633;E;<line> + 133;C (PS0), 133;D;<code> only after a command ran, 633;P;Cwd=<pwd>,
# 133;A (before the prompt), 133;B (end of PS1). Values are escaped like
# decodeOsc633Value expects: \ -> \\, ; and bytes < 0x20 or 0x7f -> \xHH.

# A NON-exported guard: a child bash must not inherit it.
[[ -n "${__ex_integrated-}" ]] && return
__ex_integrated=1

[[ -r /etc/bash.bashrc ]] && source /etc/bash.bashrc
[[ -r ~/.bashrc ]] && source ~/.bashrc

# PROMPT_COMMAND as an array needs bash 5.1; older shells get no markers (never guessed).
(( BASH_VERSINFO[0] > 5 || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] >= 1) )) || return 0

__ex_esc() {
  local LC_ALL=C s=$1 out= c code i
  if [[ $s != *[\\\;[:cntrl:]]* ]]; then
    REPLY=$s
    return
  fi
  for (( i = 0; i < ${#s}; i++ )); do
    c=${s:i:1}
    case $c in
      \\) out+='\\' ;;
      \;) out+='\x3b' ;;
      *)
        printf -v code '%d' "'$c"
        if (( code < 32 || code == 127 )); then printf -v c '\\x%02x' "$code"; fi
        out+=$c ;;
    esac
  done
  REPLY=$out
}

# PS0 runs in a subshell just before the command: E (the accepted line), then C.
__ex_preexec() {
  local h REPLY
  h=$(HISTTIMEFORMAT= builtin history 1)
  if [[ $h =~ ^[[:space:]]*[0-9]+\*?[[:space:]]+(.*)$ ]]; then
    __ex_esc "${BASH_REMATCH[1]}"
    printf '\e]633;E;%s\a' "$REPLY"
  fi
  printf '\e]133;C\a'
}

__ex_first() {
  local rc=$? REPLY
  if [[ -n ${__ex_hist-} && $HISTCMD != "$__ex_hist" ]]; then
    printf '\e]133;D;%s\a' "$rc"
  fi
  __ex_hist=$HISTCMD
  __ex_esc "$PWD"
  printf '\e]633;P;Cwd=%s\a\e]133;A\a' "$REPLY"
  return $rc
}

__ex_last() {
  local rc=$?
  [[ $PS1 == *'133;B'* ]] || PS1+=$'\\[\e]133;B\a\\]'
  return $rc
}

PS0+='$(__ex_preexec)'
# A string PROMPT_COMMAND becomes the one middle element; an array keeps all of its elements.
PROMPT_COMMAND=(__ex_first "${PROMPT_COMMAND[@]}" __ex_last)
