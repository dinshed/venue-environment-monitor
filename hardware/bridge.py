import re
import time

import serial

UNO_PORT = "COM5"
NODEMCU_PORT = "COM4"
BAUD_RATE = 115200

try:
    with (
        serial.Serial(UNO_PORT, BAUD_RATE, timeout=0.1) as uno,
        serial.Serial(
            NODEMCU_PORT, BAUD_RATE, timeout=0.1, write_timeout=2
        ) as nodemcu,
    ):
        # Allow both boards to restart after opening their ports.
        time.sleep(3)
        uno.reset_input_buffer()
        nodemcu.reset_input_buffer()

        print("Bridge running: Uno COM5 -> NodeMCU COM4")
        print("Press Ctrl+C to stop.")

        while True:
            uno_line = uno.readline().decode(
                "utf-8", errors="replace"
            ).strip()

            match = re.fullmatch(r"MQ output on Uno:\s*(\d+)", uno_line)
            if match:
                value = int(match.group(1))
                if 0 <= value <= 1023:
                    nodemcu.write(f"MQ:{value}\n".encode("ascii"))

            node_line = nodemcu.readline().decode(
                "utf-8", errors="replace"
            ).strip()

            if node_line:
                print(node_line)

except KeyboardInterrupt:
    print("\nBridge stopped.")
except serial.SerialException as error:
    print(f"Serial connection error: {error}")