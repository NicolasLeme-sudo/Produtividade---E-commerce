' Roda o vigia do robô do telão sem janela (chamado pelo Agendador a cada 10 min). Registro em vigia-robo.log.
Set fso = CreateObject("Scripting.FileSystemObject")
pasta = fso.GetParentFolderName(WScript.ScriptFullName)
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = pasta
sh.Run "cmd /c node vigia-robo.js", 0, True
