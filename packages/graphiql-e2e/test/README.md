# Run GraphiQL locally

The development app uses a local GraphQL.js 17 server with HTTP multipart delivery for `@defer` and `@stream` and WebSocket subscriptions.

1. From the repository root, install dependencies with Node.js 24 and pnpm.

   ```sh
   pnpm install --frozen-lockfile
   ```

2. Start GraphiQL and the test server.

   ```sh
   pnpm dev:graphiql
   ```

3. Open the Vite URL printed in the terminal, usually [http://localhost:5173](http://localhost:5173). The server listens on port 8080 and Vite proxies `/graphql` and `/subscriptions`.

If port 8080 is in use, set `GRAPHIQL_E2E_PORT` when you start the app.

```sh
GRAPHIQL_E2E_PORT=18792 pnpm dev:graphiql
```

## Inspect incremental payloads

Run this query and open **JSON** in the response pane. Numbered payloads appear as they arrive.

```graphql
query IncrementalDemo {
  deferrable {
    normalString
    ... @defer(label: "slowField") {
      deferredString(delay: 2000)
    }
  }
  streamable(delay: 650) @stream(label: "greetings", initialCount: 3) {
    text
  }
}
```

Select the first payload to see the initial data and pending IDs in the response editor. Later entries show subsequent items and the deferred field.

Select a later payload, then select **Changes** to compare the merged response immediately before and after that payload. Select **Payload** to return to its original JSON, or **Merged result** to see the current combined response.

## Inspect subscription events

1. Run this subscription and wait for the first event in **JSON**.

   ```graphql
   subscription SubscriptionDemo {
     message(delay: 2000)
   }
   ```

2. Select the first numbered event and wait for the third event. The first event stays selected. Select **Latest event** to follow new arrivals.
3. Stop the run, open another operation tab, and return to the subscription tab. Select a numbered event to inspect its JSON.

To try the same operations with the legacy Fetcher, open the app with `?legacyFetcher=true` and dismiss the upgrade banner.
