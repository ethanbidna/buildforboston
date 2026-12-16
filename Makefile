.PHONY: deploy
deploy:
	mkdir -p dist
	git archive HEAD index.html faq.html mark.svg boston.jpg ingest-logo.png style.css robots.txt sitemap.xml | tar -x -C dist
	npx --yes wrangler@4.174.0 deploy
