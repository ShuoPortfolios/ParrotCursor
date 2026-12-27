; Installer hooks. The default installer force-kills a running copy, which would also kill
; the guard process that restores the mouse cursors. So ask the app to quit by itself first.
!define RUN_KEY "Software\Microsoft\Windows\CurrentVersion\Run"

!macro NSIS_HOOK_PREINSTALL
  ; The running copy may live anywhere, so ask through a temporary copy of the new version.
  InitPluginsDir
  File "/oname=$PLUGINSDIR\${MAINBINARYNAME}-quit.exe" "${MAINBINARYSRCPATH}"
  ExecWait '"$PLUGINSDIR\${MAINBINARYNAME}-quit.exe" --quit'
  Sleep 1500
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Start-with-Windows already on: point it at the installed copy.
  ReadRegStr $0 HKCU "${RUN_KEY}" "${MAINBINARYNAME}"
  ${If} $0 != ""
    WriteRegStr HKCU "${RUN_KEY}" "${MAINBINARYNAME}" '"$INSTDIR\${MAINBINARYNAME}.exe"'
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --quit'
  Sleep 1500
  ; Only remove the entry that starts this copy.
  ${If} $UpdateMode <> 1
    ReadRegStr $0 HKCU "${RUN_KEY}" "${MAINBINARYNAME}"
    ${If} $0 == '"$INSTDIR\${MAINBINARYNAME}.exe"'
      DeleteRegValue HKCU "${RUN_KEY}" "${MAINBINARYNAME}"
    ${EndIf}
  ${EndIf}
!macroend
