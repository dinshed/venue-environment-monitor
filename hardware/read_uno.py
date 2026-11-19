import time
import serial

with serial.Serial("COM5", 115200, timeout=2) as uno:
    time.sleep(2)
    uno.reset_input_buffer()

    for _ in range(10):
        line = uno.readline().decode("utf-8", errors="replace").strip()
        print(line if line else "(no data received)")