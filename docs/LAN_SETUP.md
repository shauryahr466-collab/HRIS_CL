# LAN setup

## Start the app

1. Open the project folder on the plant PC.
2. Double-click `start.cmd`.
3. The window shows the address, the port and the database path.
4. Leave the window open while people use the app.

## Make it start after a restart

1. Open Task Scheduler.
2. Create a task that runs `start.cmd` at startup.
3. Set it to run whether or not anyone is logged in.
4. Test it by restarting the plant PC.

## Fixed IP and firewall

1. Read the current IP from the startup line, for example `192.168.1.20`.
2. Set a fixed IP or a DHCP reservation for the plant PC.
3. Open port 3000 in Windows Firewall for the office network only.
4. Management and Security Head type: `http://192.168.1.20:3000`

## If the app does not open from another computer

1. Check the plant PC is on and `start.cmd` is running.
2. Check the IP address has not changed.
3. Check Windows Firewall allows port 3000 on the office network.
4. Try the address again: `http://192.168.1.20:3000`
