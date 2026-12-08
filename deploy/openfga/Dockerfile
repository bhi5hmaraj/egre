# OpenFGA for Egre on Railway (docs/deploy.md): the openfga binary on Alpine,
# so that start.sh can create the openfga database in the project's one
# Postgres, run `openfga migrate`, then `openfga run`.
FROM openfga/openfga:v1.23.0 AS openfga

FROM alpine:3.22
RUN apk add --no-cache postgresql16-client
COPY --from=openfga /openfga /usr/local/bin/openfga
COPY start.sh /start.sh
USER 65532
EXPOSE 8080
CMD ["sh", "/start.sh"]
