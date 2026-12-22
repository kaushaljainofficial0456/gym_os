BARBELL CONNECTOR FOR HIKVISION TERMINALS
=========================================

What it does
  Runs on a Windows PC at the gym. Reads verified scans from the Hikvision
  terminal on the gym network and sends them to Barbell over HTTPS.
  The terminal is never put on the internet. Faces, fingerprints and
  photos never leave the terminal; Barbell receives the person's
  Employee No., the time and the event codes.

Install (about 10 minutes)
  1. In Barbell: Access -> Connections -> Connect an access system ->
     "Hikvision terminal". Copy the Connection ID and the connector
     secret (shown ONCE).
  2. Unzip this folder on the gym PC (Windows 10/11 or Server 2016+, 64-bit).
  3. Right-click Start -> "Windows PowerShell (Admin)" / "Terminal (Admin)":
       cd <unzipped folder>
       powershell -ExecutionPolicy Bypass -File .\install.ps1
     Answer the questions. The script tests the terminal and Barbell,
     installs the "Barbell Connector (Hikvision)" service and starts it.
     Mistyped something? Run it again with -Reconfigure at the end.
  4. Run the terminal test to get its serial number, then in Barbell:
     Access -> Devices -> Add device, identifier = that serial number,
     connection = the Hikvision connection.
  5. Map members: Access -> Members, map each person's terminal Employee
     No. to their Barbell profile.

Everyday commands (PowerShell as administrator, in C:\Program Files\BarbellConnector)
  Status:          .\node\node.exe app\src\cli.js status --config config.json
  Test terminal:   .\node\node.exe app\src\cli.js test-device --config config.json
  Test Barbell:    .\node\node.exe app\src\cli.js test-cloud --config config.json
  Stop / start:    Stop-Service BarbellConnector  /  Start-Service BarbellConnector
  Logs:            logs\connector.log

Uninstall
  powershell -ExecutionPolicy Bypass -File .\uninstall.ps1 [-RemoveFiles]

Full guide: docs/HIKVISION_INTEGRATION.md in the Barbell repository.
