#!/bin/bash
set -e
DIR="/root/ring-activator/selfhost-server"
BACKUP_DIR="$DIR/data/backups"
mkdir -p "$BACKUP_DIR"
if [ -f "$DIR/data/store.enc" ]; then
  cp "$DIR/data/store.enc" "$BACKUP_DIR/store-$(date +%F-%H%M).enc"
else
  cp "$DIR/data/store.json" "$BACKUP_DIR/store-$(date +%F-%H%M).json"
fi
find "$BACKUP_DIR" -type f -mtime +30 -delete