#!/bin/sh
set -eu

config_dir=$(mktemp -d)
trap 'rm -rf "$config_dir"' EXIT

mc --config-dir "$config_dir" alias set cloudvault http://minio:9000 \
  "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" --api S3v4
mc --config-dir "$config_dir" mb --ignore-existing --region "$AWS_REGION" "cloudvault/$S3_BUCKET"
mc --config-dir "$config_dir" anonymous set none "cloudvault/$S3_BUCKET"
