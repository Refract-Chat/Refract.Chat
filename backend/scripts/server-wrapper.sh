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


# Check if there are any pending migration with sequelize
STATUS=$( npx sequelize db:migrate:status )

if echo $STATUS | grep "down "; then # output contains down migration
  echo "There are pending migrations, please run these manually!"
  echo "Local: \"npx sequelize-cli db:migrate\""
  echo "Docker: \"docker compose exec backend npx sequelize-cli db:migrate\""
  exit 2
else
  echo "No pending migration, starting server..."
  exec pm2-runtime --raw start ecosystem.config.cjs
  exit 0
fi
