; SPDX-License-Identifier: MIT
; Copyright (c) 2026 Max Boksem

; Hooks Tauri's NSIS setup inserts into its script.
;
; maxd runs as a logon task of the user's own, from the copy the app keeps
; in %LOCALAPPDATA%\MaxHQ\bin\current, so removing the app's files leaves it
; running. Once they're gone, that copy uninstalls the service, as maxd does
; on a Mac when its app is deleted. This runs after the app's files are
; removed rather than before, because the uninstaller can still be cancelled
; before then, while it waits for the app to quit. An update runs the old
; uninstaller with /UPDATE, and the service stays then: the new app moves it
; to its own maxd. Ticking "Delete the application data" deletes maxd's data
; and logs too.

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    SetShellVarContext current
    ${If} ${FileExists} "$LOCALAPPDATA\MaxHQ\bin\current\maxd.exe"
      ${If} $DeleteAppDataCheckboxState = 1
        nsExec::Exec '"$LOCALAPPDATA\MaxHQ\bin\current\maxd.exe" service uninstall --delete-data'
      ${Else}
        nsExec::Exec '"$LOCALAPPDATA\MaxHQ\bin\current\maxd.exe" service uninstall'
      ${EndIf}
      ; The exit code. The app is gone either way, so a service that wouldn't
      ; go is left for `maxd service uninstall` by hand.
      Pop $0
    ${EndIf}
  ${EndIf}
!macroend
