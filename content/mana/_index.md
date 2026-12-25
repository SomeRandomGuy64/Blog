+++
title = "Mana watch list"
# /mana/ — my private Hibachi Mana zatsudan watch list, the same page as /higuchi/
# (layouts/higuchi/section.html, js/fazon-higuchi.js) with its own list. This repo is public, so
# nothing about the videos lives here: the page is an empty shell and the API only gives the list
# to the owner account (Fazon-Backend, api/watchlist.go).
type = "higuchi"
list = "mana"
private = true
outputs = ["html"]
[build]
  list = "never"
[sitemap]
  disable = true
+++
