FROM golang:1.24.8-bookworm AS minio-build
ENV CGO_ENABLED=0
RUN go install github.com/minio/minio@RELEASE.2025-10-15T17-29-55Z

FROM golang:1.24.8-bookworm AS mc-build
ENV CGO_ENABLED=0
RUN go install github.com/minio/mc@RELEASE.2025-08-13T08-35-41Z

FROM alpine:3.22 AS server
RUN addgroup -S -g 10001 cloudvault && \
    adduser -S -D -H -u 10001 -G cloudvault cloudvault && \
    mkdir -p /data /home/cloudvault && chown cloudvault:cloudvault /data /home/cloudvault
COPY --from=minio-build /go/bin/minio /usr/local/bin/minio
USER cloudvault
ENV HOME=/home/cloudvault
EXPOSE 9000 9001
ENTRYPOINT ["minio"]
CMD ["server", "/data", "--console-address", ":9001"]

FROM alpine:3.22 AS init
COPY --from=mc-build /go/bin/mc /usr/local/bin/mc
COPY init.sh /usr/local/bin/init.sh
USER 10001:10001
ENV HOME=/tmp
ENTRYPOINT ["/bin/sh", "/usr/local/bin/init.sh"]
