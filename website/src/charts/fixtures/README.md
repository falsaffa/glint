Chart configs as each version of the format wrote them. Never change one: they
stand for charts that people have saved. Each must still upgrade to the latest
version and pass its checks, which `upgrade.test.ts` makes sure of. When a new
version comes, add a folder for it with configs that use what it adds.
