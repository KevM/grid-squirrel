# Products

The products route owns session checks, the debug query and page layout. After authentication,
`server/load-products.ts` combines authorized homes with Tesla vehicles. Only the fields in
`contracts/product.ts` should cross into the cards. A failed vehicle lookup leaves homes available,
and a missing tariff affects only that home.

The components own the cards and empty states. Site State owns power requests and rate labels.
`use-product-readings.ts` manages page visibility and cancellation for the current list.
`product-card-polling.ts` requests cached power once per minute for each linked home, skipping
outstanding requests independently. Vehicles never need a power request.
