CC = gcc
CFLAGS = -Wall -Wextra -Werror -std=c11 -O2
TARGET = linked_allocation
SRC = linked_allocation.c
HDR = linked_allocation.h

all: $(TARGET)

$(TARGET): $(SRC) $(HDR)
	$(CC) $(CFLAGS) $(SRC) -o $(TARGET)

clean:
	rm -f $(TARGET) $(TARGET).exe disk_state.bin

.PHONY: all clean
