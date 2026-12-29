PORT ?= 8000
SATURATION ?= 1

EXTENSIONS := jpg jpeg png tif
CARDS := $(filter-out %-color.jpg,$(foreach e,$(EXTENSIONS),$(wildcard images/*.$(e))))
COLORED := $(addsuffix -color.jpg,$(basename $(CARDS)))

.PHONY: help start color serve clean
.DELETE_ON_ERROR:
# Each coloring run needs about 3.5 GB of memory
.NOTPARALLEL:

help:
	@echo "Usage: make <target> [PORT=8000] [SATURATION=1]"
	@echo
	@echo "  start   color all cards in images, then start the server"
	@echo "  color   color the cards that have no color version yet"
	@echo "  serve   start the server"
	@echo "  clean   remove the color versions"

start: color serve

color: $(COLORED)

serve:
	@echo "Open http://localhost:$(PORT)/ or, for your own cards, http://localhost:$(PORT)/?collection=none"
	@python3 -m http.server $(PORT)

clean:
	rm -f $(COLORED)

define rule
images/%-color.jpg: images/%.$(1) | node_modules
	bin/colorize.js -s $$(SATURATION) $$< $$@
endef
$(foreach e,$(EXTENSIONS),$(eval $(call rule,$(e))))

node_modules:
	npm install
