#!/bin/bash

# wait for the database, for up to two minutes; then exit, so the container's restart policy tries again
# (and the failure shows) instead of waiting here forever
tries=0
until npx sequelize db:migrate:status
do
    tries=$((tries + 1))
    if [ "$tries" -ge 120 ]; then
        echo "The database didn't answer within two minutes."
        exit 1
    fi
    echo ...
    sleep 1
done

# apply pending migrations, or with AUTO_MIGRATE=false refuse to start until someone has
if [ "$AUTO_MIGRATE" != "false" ]; then
  if ! npx sequelize db:migrate; then
    echo "Database migration failed, not starting the server."
    exit 1
  fi
elif npx sequelize db:migrate:status | grep "down "; then
  echo "There are pending migrations, and AUTO_MIGRATE is off. Please run these manually!"
  echo "Docker: \"docker compose run --rm backend yarn migrate\""
  exit 2
fi

echo "Database is up to date, starting server..."
exec pm2-runtime --raw start ecosystem.config.cjs
