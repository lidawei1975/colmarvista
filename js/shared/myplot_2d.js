
/**
 * 2D NMR Plot Class (plotit)
 *
 * External libraries / companion classes (resolved via constructor options or global scope):
 * - d3: D3.js visualization library
 * - webgl_contour_plot: WebGL 2D contour renderer (myplot_webgl_2d.js)
 * - cross_section_plot: 1D cross-section / projection renderer (optional)
 * - fitting_plot: Pseudo-3D fitting scatter/line plot renderer (optional, or passed via input.fitting_plot_class)
 *
 * All spectrum data, state flags, tooltips, and view-sync callbacks are encapsulated
 * as instance properties on `plotit` (passed via `input` or updated via setter methods).
 */

/**
 * Constructor for plotit object.
 * @param {*} input 
 */
function plotit(input) {

    this.xscales = new Array();
    this.yscales = new Array();


    const x_ref = (typeof input.x_ppm_ref === 'number') ? input.x_ppm_ref : 0;
    const y_ref = (typeof input.y_ppm_ref === 'number') ? input.y_ppm_ref : 0;
    this.xscale = [input.x_ppm_start + x_ref, input.x_ppm_start + x_ref + input.x_ppm_step * input.n_direct];
    this.yscale = [input.y_ppm_start + y_ref, input.y_ppm_start + y_ref + input.y_ppm_step * input.n_indirect];
    if (Array.isArray(this.xscale) && !isNaN(this.xscale[0]) && !isNaN(this.xscale[1])) {
        this.init_xscale = [this.xscale[0], this.xscale[1]];
    }
    if (Array.isArray(this.yscale) && !isNaN(this.yscale[0]) && !isNaN(this.yscale[1])) {
        this.init_yscale = [this.yscale[0], this.yscale[1]];
    }



    this.HEIGHT = input.HEIGHT;
    this.WIDTH = input.WIDTH;
    this.MARGINS = input.MARGINS;
    this.fontsize = input.fontsize ? input.fontsize : 24; //default fontsize is 24
    this.PointData = input.PointData;
    this.drawto = input.drawto;
    this.drawto_legend = input.drawto_legend;
    this.drawto_peak = input.drawto_peak;
    this.size = input.size;
    this.data1 = [];  //peaks that match compound
    this.data2 = [];  //remove it??
    // Compatibility properties for SPIN metabolomics
    this.show_peak = 1;
    this.show_recon = (typeof input.show_recon !== 'undefined') ? !!input.show_recon : true;
    this.stage = (typeof input.stage !== 'undefined') ? input.stage : 1;
    this.b0 = input.b0 || input.observed_frequency || input.observing_frequency || null;
    const defaultShapes = [
        "M 0 -4 L 4 4 L -4 4 Z",              // triangle
        "M 0 -4 L 4 0 L 0 4 L -4 0 Z",        // diamond
        "M -4 -1 L -1 -1 L -1 -4 L 1 -4 L 1 -1 L 4 -1 L 4 1 L 1 1 L 1 4 L -1 4 L -1 1 L -4 1 Z", // cross
        "M -3 -3 L 3 -3 L 3 3 L -3 3 Z",      // square
        "M -4 0 A 4 4 0 1 0 4 0 A 4 4 0 1 0 -4 0" // circle
    ];
    this.shapes = (Array.isArray(input.shapes) && input.shapes.length > 0) ? input.shapes : defaultShapes;
    this.brushend_time = 0.0;
    this.levels = input.levels || [];
    this.negative_levels = input.negative_levels || [];
    this.colors = input.colors || [[0.7, 0.7, 0.7, 1.0]];
    this.colors_negative = input.colors_negative || [];
    this.overlays = [];
    this.polygon_length = [];
    this.polygon_length_negative = [];
    this.levels_length = [];
    this.levels_length_negative = [];
    this.points_start = [];
    this.points_start_negative = [];
    this.contour_lbs = [];
    this.contour_lbs_negative = [];
    this.points = new Float32Array(0);
    this.cutoff = (this.levels && this.levels.length > 0) ? this.levels[0] * 0.99 : 0;
    this.cutoff_negative = (this.negative_levels && this.negative_levels.length > 0)
        ? (this.negative_levels[0] < 0 ? this.negative_levels[0] * 0.99 : -this.negative_levels[0] * 0.99)
        : (this.cutoff ? -Math.abs(this.cutoff) : 0);
    this.realdata = [];

    // Encapsulated data, tooltip, and configuration properties
    if (Array.isArray(input.spectra)) {
        this.spectra = input.spectra;
    } else if (input.spectrum) {
        this.spectra = [input.spectrum];
    } else if (input && typeof input.n_direct !== 'undefined' && typeof input.x_ppm_start !== 'undefined') {
        this.spectra = [input];
    } else {
        this.spectra = [];
    }
    this.local_spectra = input.local_spectra || null;
    this.tooldiv = input.tooldiv || null;
    if (!this.tooldiv && typeof document !== 'undefined') {
        this.tooldiv = document.getElementById("information_bar");
    }
    this.peak_group = input.peak_group || null;
    this.plot_group_id = input.plot_group_id || "plot_group";
    this.current_reprocess_spectrum_index = (typeof input.current_reprocess_spectrum_index === 'number') ? input.current_reprocess_spectrum_index : -1;
    this.on_sync_views = (typeof input.on_sync_views === 'function') ? input.on_sync_views : null;
    this.fitting_plot_class = input.fitting_plot_class || (typeof fitting_plot !== 'undefined' ? fitting_plot : null);


    this.inter_window_channel = input.inter_window_channel; //for inter-window coupling


    this.left = -1000;
    this.righ = 1000;
    this.top = 1000;
    this.bottom = -1000;

    this.drawto_contour = input.drawto_contour;
    this.drawto_infor = input.drawto_infor || (typeof document !== 'undefined' && document.getElementById("plot_infor") ? "plot_infor" : null);

    this.x_ppm_start = input.x_ppm_start;
    this.x_ppm_step = input.x_ppm_step;
    this.y_ppm_start = input.y_ppm_start;
    this.y_ppm_step = input.y_ppm_step;
    this.x_ppm_ref = input.x_ppm_ref || 0;
    this.y_ppm_ref = input.y_ppm_ref || 0;
    this.n_direct = input.n_direct;
    this.n_indirect = input.n_indirect;

    /**
     * Flag to draw horizontal and vertical cross section. IF not set in input, default is off
     */
    this.horizontal = input.horizontal ? input.horizontal : false;
    this.vertical = input.vertical ? input.vertical : false;

    this.spectral_order = [];

    this.peak_level = 0.0;
    this.peak_level_negative = 0.0;

    this.allow_brush_to_remove = false; //default is false

    this.peak_color = "#FF0000"; //default color is red
    this.assigned_peak_color = "#0000FF";
    this.peak_color_scale = d3.scaleSequential(d3.interpolateRdBu); //default color scale is Red-Blue. 
    this.peak_color_flag = 'SOLID'; //default is solid, can be a color-map, depending on some peak properties
    this.peak_size = 4;
    this.peak_thickness = 1;
    this.filled_peaks = true; //default is true, can be false if we want to show only the outline of the peaks

    this.new_peaks = []; //a deep copy of peaks from one spectrum, 
    this.visible_peaks = []; //visible peaks in the current plot, used for peak labels
    this.$peaks_text_svg = null; //svg element for peak labels
    this.refreshFilteredPeakLabels = null;
    this.peak_fontsize = 24; //default font size is 24 for peak labels

    /**
     * Init cross section plot
     * At this time, height is 200, width is the same as the main plot
     * data is empty
     * x_domain is this.xcale
     * y_domain is [0,1]
     */
    this.current_spectral_index = 0;
    this.b_show_cross_section = (typeof input.b_show_cross_section === 'boolean')
        ? input.b_show_cross_section
        : (typeof cross_section_plot !== 'undefined');
    this.b_show_projection = false;
    if (this.b_show_cross_section && typeof cross_section_plot !== 'undefined') {
        this.x_cross_section_plot = new cross_section_plot(this);
        this.x_cross_section_plot.init(this.WIDTH, 200, this.xscale, [0, 1], { top: 10, right: this.MARGINS.right, bottom: 10, left: this.MARGINS.left }, "cross_section_svg_x", "horizontal");
        this.y_cross_section_plot = new cross_section_plot(this);
        this.y_cross_section_plot.init(200, this.HEIGHT, [0, 1], this.yscale, { top: this.MARGINS.top, right: 10, bottom: this.MARGINS.bottom, left: 10 }, "cross_section_svg_y", 'vertical');
    } else {
        this.x_cross_section_plot = null;
        this.y_cross_section_plot = null;
    }

    this.lastCallTime_zoom_x = Date.now();
    this.lastCallTime_zoom_y = Date.now();

    this.predicted_peaks = [];

    this.zoom_on_call_function = null;


    this.hline_ppm = null;
    this.vline_ppm = null;
    this.cross_line_timeout = null;
    this.cross_line_pause_flag = false;

    this.magnifying_glass = false;
    this.magnifying_glass_ratio = 4.0; //default is 2.0
    this.magnifying_glass_size = 10; //default is 10% of the plot size

    this.extra_peaks = []; // Array to store extra peaks (e.g., theoretical)
    this.$extra_peaks_group = null; // SVG group for extra peaks

    this.assignment_overlay_data = []; // Array to store incoming assignment overlay items
    this.$assignment_overlay_group = null; // SVG group for assignment overlay
    this.show_matched_assignments = true;

    this.selected_peak_cross_pos = null; // { x_ppm, y_ppm }
    this.$selected_peak_cross_group = null; // SVG group for selected peak cross marker

    this.xlabel_text = input.xlabel || "Chemical Shift (ppm)";
    this.ylabel_text = input.ylabel || "Chemical Shift (ppm)";
};

/**
 * Sets or updates the active spectra array on this plot instance and its WebGL contour renderer.
 */
plotit.prototype.set_spectra = function (spectra) {
    let arr = Array.isArray(spectra) ? spectra : (spectra ? [spectra] : []);
    this.spectra = arr;
    this.local_spectra = arr;
    if (this.contour_plot) {
        this.contour_plot.spectra = arr;
    }
};

/**
 * Sets the workflow stage (e.g. 1 = peak picking, 2 = compound matching in SPIN).
 */
plotit.prototype.set_stage = function (s) {
    this.stage = s;
};

/**
 * Resolves the active spectra array from instance properties.
 * Prioritizes this.local_spectra, this.spectra, and this.spectrum.
 */
plotit.prototype.get_spectra = function () {
    if (this.local_spectra && this.local_spectra.length > 0) return this.local_spectra;
    if (this.spectra && this.spectra.length > 0) return this.spectra;
    if (this.spectrum) return [this.spectrum];
    return [];
};

/**
 * Resolves the information element (span/div) where coordinates (ppm, hz, intensity, S/N)
 * are displayed on mouse hover.
 * Guards against overwriting system-level status divs like SPIN's <div id="infor" style="color: red">.
 */
plotit.prototype.get_infor_element = function (tooltip) {
    if (this.drawto_infor) {
        let el = document.getElementById(this.drawto_infor);
        if (el) return el;
    }
    let tip = tooltip || this.tooldiv || null;
    if (!tip && typeof document !== 'undefined') {
        tip = document.getElementById("information_bar");
    }
    if (tip) {
        if (tip.querySelector) {
            let span = tip.querySelector("span");
            if (span) return span;
        }
        return tip;
    }
    if (typeof document !== 'undefined') {
        let el = document.getElementById("infor");
        // Never overwrite system status elements with red text
        if (el && el.style && el.style.color === "red") {
            return null;
        }
        return el;
    }
    return null;
};

/**
 * Enables magnifying glass.
 *
 * @param {any} flag - Flag
 * @param {any} ratio - Ratio
 * @param {any} size - Size
 */
plotit.prototype.enable_magnifying_glass = function (flag, ratio, size) {
    this.magnifying_glass = flag ? flag : false; //default is false
    this.magnifying_glass_ratio = ratio ? ratio : 4.0; //default is 4.0
    this.magnifying_glass_size = size ? size : 10; //default is 10% of the plot size
    if (!this.magnifying_glass) this.clear_magnifier();
};

plotit.prototype.clear_magnifier = function () {
    if (this.magnifier_overlay && !this.magnifier_overlay.container.property("hidden")) {
        this.contour_plot.drawScene();
    }
};

plotit.prototype.draw_magnifier_overlay = function (source, lens) {
    if (!lens) {
        if (this.magnifier_overlay && !this.magnifier_overlay.container.property("hidden")) {
            this.magnifier_overlay.container.property("hidden", true);
            source.style.removeProperty("mask-image");
        }
        return;
    }

    const maskId = `${this.clipId}_magnifier_mask`;
    if (!this.magnifier_overlay) {
        // Keep the lens outside the source SVG so it cannot be magnified or exported itself.
        const container = d3.select(source.parentElement).append("div")
            .attr("class", "plot-magnifier")
            .attr("aria-hidden", "true")
            .attr("inert", "")
            .property("hidden", true)
            .style("position", "absolute")
            .style("inset", "0")
            .style("pointer-events", "none");
        const svg = container.append("svg").attr("width", "100%").attr("height", "100%");
        const mask = svg.append("defs").append("mask")
            .attr("id", maskId)
            .attr("maskUnits", "userSpaceOnUse")
            .attr("x", 0).attr("y", 0)
            .attr("width", "100%").attr("height", "100%");
        mask.append("rect").attr("width", "100%").attr("height", "100%").attr("fill", "white");
        const cutout = mask.append("rect").attr("fill", "black");

        const viewport = svg.append("svg").style("overflow", "hidden");
        const content = viewport.append("g").attr("clip-path", `url(#${this.clipId})`);
        const copy = content.append("use").attr("href", `#${this.$vis.attr("id")}`);
        this.magnifier_overlay = { container, cutout, viewport, content, copy };
    }

    const [left, right] = this.xRange.range();
    const [bottom, top] = this.yRange.range();
    const x = left + lens.left * (right - left);
    const y = top + lens.top * (bottom - top);
    const width = lens.width * (right - left);
    const height = lens.height * (bottom - top);
    const cursorX = this.xRange(lens.cursor[0]);
    const cursorY = this.yRange(lens.cursor[1]);

    const { container, cutout, viewport, content, copy } = this.magnifier_overlay;
    cutout.attr("x", x).attr("y", y).attr("width", width).attr("height", height);
    viewport.attr("x", x).attr("y", y).attr("width", width).attr("height", height);
    content.attr("transform", `translate(${width / 2},${height / 2}) scale(${lens.ratio}) translate(${-cursorX},${-cursorY})`);
    copy.attr("width", this.WIDTH).attr("height", this.HEIGHT);
    if (container.property("hidden")) {
        container.property("hidden", false);
        source.style.maskImage = `url(#${maskId})`;
    }
};

/**
 * Sets labels.
 *
 * @param {any} xlabel - Xlabel
 * @param {any} ylabel - Ylabel
 */
plotit.prototype.set_labels = function (xlabel, ylabel) {
    if (xlabel !== undefined) this.xlabel_text = xlabel;
    if (ylabel !== undefined) this.ylabel_text = ylabel;

    if (this.$vis) {
        this.$vis.selectAll('.xlabel').text(this.xlabel_text);
        this.$vis.selectAll('.ylabel').text(this.ylabel_text);
    }
};



/**
 * Set a on call function for zoom event
 */
plotit.prototype.set_zoom_on_call_function = function (func) {
    if (this.zoom_on_call_function === null) {
        this.zoom_on_call_function = func;
    }
    else {
        console.log("zoom_on_call_function is already set. Can't set it again");
    }

};

/**
 * Called when user resize the plot
 * @param {*} input 
 */
plotit.prototype.update = function (input) {

    var self = this;

    this.HEIGHT = input.HEIGHT ? input.HEIGHT : this.HEIGHT; //if input.HEIGHT is not provided, keep the old value
    this.WIDTH = input.WIDTH ? input.WIDTH : this.WIDTH; //if input.WIDTH is not provided, keep the old value
    this.MARGINS = input.MARGINS ? input.MARGINS : this.MARGINS; //if input.MARGINS is not provided, keep the old value
    this.fontsize = input.fontsize ? input.fontsize : this.fontsize; //if input.fontsize is not provided, keep the old value


    this.xRange.range([this.MARGINS.left, this.WIDTH - this.MARGINS.right]);
    this.yRange.range([this.HEIGHT - this.MARGINS.bottom, this.MARGINS.top]);



    /**
     * thickness of the axis line is 5% of the fontsize, round to integer
     * and make sure it is at least 1 pixel
     */
    let thickness = Math.round(this.fontsize * 0.05);
    if (thickness < 1) {
        thickness = 1;
    }

    this.xAxis.scale(this.xRange).tickSizeInner(6 * thickness);
    this.yAxis.scale(this.yRange).tickSizeInner(6 * thickness);


    /**
     * Update brush extent
     */
    this.brush = d3.brush()
        .extent([[this.MARGINS.left, this.MARGINS.top], [this.WIDTH - this.MARGINS.right, this.HEIGHT - this.MARGINS.bottom]])
        .on("end", this.brushend.bind(this));

    this.$brush_element.call(this.brush);


    this.lineFunc.x(function (d) { return self.xRange(d[0]); })
        .y(function (d) { return self.yRange(d[1]); })
        .curve(d3.curveBasis);


    this.$xAxis_svg.attr('transform', 'translate(0,' + (this.HEIGHT - this.MARGINS.bottom) + ')').call(this.xAxis);
    this.$yAxis_svg.attr('transform', 'translate(' + (this.MARGINS.left) + ',0)').call(this.yAxis);

    this.$xAxis_svg.select(".domain").style("stroke-width", thickness + "px");
    this.$xAxis_svg.selectAll(".tick line").style("stroke-width", thickness + "px");

    this.$yAxis_svg.select(".domain").style("stroke-width", thickness + "px");
    this.$yAxis_svg.selectAll(".tick line").style("stroke-width", thickness + "px");


    // Update X Label Group Position
    const xLabelX = this.MARGINS.left + (this.WIDTH - this.MARGINS.left - this.MARGINS.right) / 2;
    const xLabelY = this.HEIGHT - this.MARGINS.bottom / 2 + this.fontsize / 2 + 15;

    this.$vis.select('.x-label-group')
        .attr("transform", `translate(${xLabelX}, ${xLabelY})`);

    this.$vis.selectAll('.xlabel')
        .attr("font-size", this.fontsize + "px");

    // Update Y Label Group Position
    const yLabelX = this.MARGINS.left / 2 - this.fontsize / 2 - 15;
    const yLabelY = this.HEIGHT / 2;

    this.$vis.select('.y-label-group')
        .attr("transform", `translate(${yLabelX}, ${yLabelY}) rotate(-90)`);

    this.$vis.selectAll('.ylabel')
        .attr("font-size", this.fontsize + "px")
        .text(this.ylabel_text);

    this.$vis.selectAll('.xlabel')
        .attr("font-size", this.fontsize + "px")
        .text(this.xlabel_text);



    this.$rect
        .attr("x", this.MARGINS.left)
        .attr("y", this.MARGINS.top)
        .attr("width", Math.max(0, this.WIDTH - this.MARGINS.right - this.MARGINS.left))
        .attr("height", Math.max(0, this.HEIGHT - this.MARGINS.bottom - this.MARGINS.top));


    /**
     * Update webgl contour. No need to update view
     */
    // this.contour_plot.setCamera_ppm(this.xscale[0], this.xscale[1], this.yscale[0], this.yscale[1]);
    this.contour_plot.drawScene();

    /**
     * Update peaks if there is any
     */
    this.reset_axis();

    if (this.x_cross_section_plot) this.x_cross_section_plot.resize_x(this.WIDTH, { top: 10, right: this.MARGINS.right, bottom: 10, left: this.MARGINS.left });
    if (this.y_cross_section_plot) this.y_cross_section_plot.resize_y(this.HEIGHT, { top: this.MARGINS.top, right: 10, bottom: this.MARGINS.bottom, left: 10 });

};


/**
 * When zoom or resize, we need to reset the axis
 */
plotit.prototype.reset_axis = function () {

    let self = this;

    /**
     * Estimate the number of ticks based on the width of the plot and the fontsize
     */
    const estimatedTickWidth = self.fontsize * 4; // Approximate label length
    const maxTicks = Math.floor((this.WIDTH - this.MARGINS.left - this.MARGINS.right) / estimatedTickWidth);
    this.xAxis.ticks(maxTicks);

    /**
     * Estimate the number of ticks based on the height of the plot and the fontsize
     */
    const estimatedTickHeight = self.fontsize * 2; // Approximate label height
    const maxTicksY = Math.floor((this.HEIGHT - this.MARGINS.top - this.MARGINS.bottom) / estimatedTickHeight);
    this.yAxis.ticks(maxTicksY);

    this.$xAxis_svg.call(this.xAxis);
    this.$yAxis_svg.call(this.yAxis);

    // Re-apply custom labels if set
    if (this.$vis) {
        this.$vis.selectAll('.xlabel').text(this.xlabel_text);
        this.$vis.selectAll('.ylabel').text(this.ylabel_text);
    }
    this.$vis.selectAll(".xaxis>.tick>text")
        .each(function () {
            d3.select(this).style("font-size", self.fontsize + "px");
        });
    this.$vis.selectAll(".yaxis>.tick>text")
        .each(function () {
            d3.select(this).style("font-size", self.fontsize + "px");
        });

    if (this.secondary_x_config && typeof this.update_secondary_x_axis === 'function') {
        this.update_secondary_x_axis();
    }
    if (this.secondary_y_config && typeof this.update_secondary_y_axis === 'function') {
        this.update_secondary_y_axis();
    }



    /**
     * Reset the position of peaks
     */
    this.$vis.selectAll('.peak')
        .attr('cx', function (d) {
            return self.xRange(d.X_PPM);
        })
        .attr('cy', function (d) {
            return self.yRange(d.Y_PPM);
        });

    /**
     * Also need to reset the position of peak text
     */
    this.$vis.selectAll('.peak_text')
        .attr('x', function (d) {
            d.x = self.xRange(d.X_TEXT_PPM);
            return d.x;
        })
        .attr('y', function (d) {
            d.y = self.yRange(d.Y_TEXT_PPM);
            return d.y;
        });

    /**
     * Reset peak_line as well
     */
    this.$vis.selectAll('.peak_line')
        .attr('x2', function (d) {
            return self.xRange(d.X_PPM);
        })
        .attr('y2', function (d) {
            return self.yRange(d.Y_PPM);
        })
        .attr('x1', function (d) {
            if (Math.abs(d.x - self.xRange(d.X_PPM)) > Math.abs(d.y - self.yRange(d.Y_PPM))) {
                if (d.x > self.xRange(d.X_PPM)) {
                    return d.x - d.text_width / 2;
                }
                else {
                    return d.x + d.text_width / 2;
                }
            }
            else {
                return d.x;
            }
        })
        .attr('y1', function (d) {
            if (Math.abs(d.x - self.xRange(d.X_PPM)) > Math.abs(d.y - self.yRange(d.Y_PPM))) {
                return d.y;
            }
            else {
                if (d.y > self.yRange(d.Y_PPM)) {
                    return d.y - 0.5 * self.peak_fontsize;
                }
                else {
                    return d.y + 0.5 * self.peak_fontsize;
                }
            }
        });

    /**
     * Reset position of predicted peaks, if any
     */
    self.x = d3.scaleLinear().range([self.MARGINS.left, self.WIDTH - self.MARGINS.right])
        .domain(self.xscale);
    self.y = d3.scaleLinear().range([self.HEIGHT - self.MARGINS.bottom, self.MARGINS.top])
        .domain(self.yscale);

    self.line = d3.line()
        .x((d) => self.x(d[0]))
        .y((d) => self.y(d[1]));

    for (let i = 0; i < this.predicted_peaks.length; i++) {
        this.$vis.selectAll('.predicted_peak_' + i)
            .attr("d", self.line(this.predicted_peaks[i]));
    }


    /**
     * Reset vline and hline
     */
    this.$vis.selectAll(".hline").attr("d", self.lineFunc(self.hline_data));
    this.$vis.selectAll(".vline").attr("d", self.lineFunc(self.vline_data));

    /**
     * Reset compound peaks position if any
     */
    if (this.$vis) {
        this.$vis.selectAll(".compound2")
            .attr("transform", function (d) { return "translate(" + self.xRange(d.x) + "," + self.yRange(d.y) + ")"; });
    }

    /**
     * Reset SPIN mode peak symbols (.point, .point_match, .dss, .dss2, .line)
     */
    if (typeof this.transition_data === "function") {
        this.transition_data();
    }

    /**
     * Update extra peaks position
     */
    /**
     * Update extra peaks position
     */
    if (this.extra_peaks && this.extra_peaks.length > 0) {
        this.draw_extra_peaks();
    }

    if (this.assignment_overlay_data && this.assignment_overlay_data.length > 0) {
        this.draw_assignment_overlay();
    }

    if (this.bounding_box_data) {
        this.draw_bounding_box();
    }

    if (this.selected_peak_cross_pos) {
        this.draw_selected_peak_cross();
    }

    if (this.zoom_on_call_function) {
        this.zoom_on_call_function();
    }
};



/**
 * Oncall function for brush end event for zooming
 * @param {event} e 
 */
plotit.prototype.brushend = function (e) {

    /**
     * if e.selection is null, then it is a click event or clear brush event
     */
    if (!e.selection) {
        return;
    }

    let self = this;

    // Check SPIN's radio1 mode if present
    var radios = document.getElementsByName('radio1');
    for (var i = 0, length = radios.length; i < length; i++) {
        if (radios[i].checked) {
            if (radios[i].value === "zoom" || this.stage >= 2) {
                if (typeof this.brushend_zoom === 'function') {
                    this.brushend_zoom(e.selection);
                    if (this.brush_element) this.brush_element.call(this.brush.move, null);
                    else if (this.$vis) this.$vis.select(".brush").call(this.brush.move, null);
                    return;
                }
            } else if (radios[i].value === "remove") {
                if (typeof this.brushend_remove === 'function') {
                    this.brushend_remove(e.selection);
                    if (this.brush_element) this.brush_element.call(this.brush.move, null);
                    else if (this.$vis) this.$vis.select(".brush").call(this.brush.move, null);
                    return;
                }
            }
        }
    }


    /**
     * IF allow_brush_to_remove is true, then do not zoom.
     * Remove all peaks within the brush
     * Remove the brush and return
     */
    if (this.allow_brush_to_remove && self.spectrum != null && self.peak_flag === 'picked') {
        this.$vis.select(".brush").call(this.brush.move, null);
        let brush_x_ppm_start = self.xRange.invert(e.selection[0][0]);
        let brush_x_ppm_end = self.xRange.invert(e.selection[1][0]);
        let brush_y_ppm_start = self.yRange.invert(e.selection[1][1]);
        let brush_y_ppm_end = self.yRange.invert(e.selection[0][1]);

        /**
         * Make sure brush_x_ppm_start < brush_x_ppm_end and brush_y_ppm_start < brush_y_ppm_end
         * Their order depends on the direction of the brush operation by the user
         */
        if (brush_x_ppm_start > brush_x_ppm_end) {
            [brush_x_ppm_start, brush_x_ppm_end] = [brush_x_ppm_end, brush_x_ppm_start];
        }
        if (brush_y_ppm_start > brush_y_ppm_end) {
            [brush_y_ppm_start, brush_y_ppm_end] = [brush_y_ppm_end, brush_y_ppm_start];
        }

        /**
         * Remove all peaks within the brush.
         * This step can't be undone !!
         */
        self.spectrum.picked_peaks_object.filter_by_columns_range(
            ["X_PPM", "Y_PPM"],
            [brush_x_ppm_start, brush_y_ppm_start],
            [brush_x_ppm_end, brush_y_ppm_end], false);

        /**
         * Redraw peaks
         */
        self.draw_peaks();

        return;
    }

    this.xscales.push(this.xscale);
    this.yscales.push(this.yscale);
    this.xscale = [self.xRange.invert(e.selection[0][0]), self.xRange.invert(e.selection[1][0])];
    this.yscale = [self.yRange.invert(e.selection[1][1]), self.yRange.invert(e.selection[0][1])];
    /**
     * scale is in unit of ppm.
     */
    this.xRange.domain(this.xscale);
    this.yRange.domain(this.yscale);

    /**
     * Update webgl contour. No change of view is needed here
     */
    if (!this.init_xscale || isNaN(this.init_xscale[0])) {
        let sInfo = Array.isArray(this.spectral_information) ? this.spectral_information[0] : this.spectral_information;
        if (sInfo && sInfo.x_ppm_start !== undefined && sInfo.x_ppm_step !== undefined && sInfo.n_direct) {
            let xRef = sInfo.x_ppm_ref || 0;
            let x0 = sInfo.x_ppm_start + xRef;
            this.init_xscale = [x0, x0 + sInfo.x_ppm_step * sInfo.n_direct];
        }
    }
    if (!this.init_yscale || isNaN(this.init_yscale[0])) {
        let sInfo = Array.isArray(this.spectral_information) ? this.spectral_information[0] : this.spectral_information;
        if (sInfo && sInfo.y_ppm_start !== undefined && sInfo.y_ppm_step !== undefined && sInfo.n_indirect) {
            let yRef = sInfo.y_ppm_ref || 0;
            let y0 = sInfo.y_ppm_start + yRef;
            this.init_yscale = [y0, y0 + sInfo.y_ppm_step * sInfo.n_indirect];
        }
    }

    this.contour_plot.setCamera_ppm(this.xscale[0], this.xscale[1], this.yscale[0], this.yscale[1]);
    this.contour_plot.drawScene();


    this.reset_axis();

    if (this.x_cross_section_plot) this.x_cross_section_plot.zoom_x(this.xscale);
    if (this.y_cross_section_plot) this.y_cross_section_plot.zoom_y(this.yscale);

    this.$vis.select(".brush").call(this.brush.move, null);

    this.send_scales_to_other_window();

    // Sync other plots
    this.sync_3d_views();
};

/**
 * Synchronize this plot's view with other linked/3D plots via host callback
 */
plotit.prototype.sync_3d_views = function (is_end = true) {
    if (typeof this.on_sync_views === 'function') {
        this.on_sync_views(this, is_end);
    }
};

/**
 * Resolves the current inter-window plot group identifier.
 */
plotit.prototype.get_plot_group_value = function () {
    if (this.peak_group) return this.peak_group;
    if (this.plot_group_id && typeof document !== 'undefined') {
        const pg_el = document.getElementById(this.plot_group_id);
        if (pg_el) return pg_el.value;
    }
    return "1";
};

/**
 * Sends scales to other window.
 */
plotit.prototype.send_scales_to_other_window = function () {

    /**
     * Get plot_group number (from 1 to 10)
     */
    let peak_group = this.get_plot_group_value();

    /**
     * Send this.xscale and this.yscale through the channel to let other windows know
     */
    if (this.inter_window_channel) {
        this.inter_window_channel.postMessage({
            type: '2d_zoom',
            peak_group: peak_group,
            xscale: this.xscale,
            yscale: this.yscale
        });
    }
}

/**
 * Zooms to.
 *
 * @param {any} x_scale - X scale
 * @param {any} y_scale - Y scale
 */
plotit.prototype.zoom_to = function (x_scale, y_scale) {
    if (!Array.isArray(x_scale) || x_scale.length < 2 || isNaN(x_scale[0]) || isNaN(x_scale[1]) ||
        !Array.isArray(y_scale) || y_scale.length < 2 || isNaN(y_scale[0]) || isNaN(y_scale[1])) return;

    if (Array.isArray(this.xscale) && Array.isArray(this.yscale)) {
        this.xscales.push([this.xscale[0], this.xscale[1]]);
        this.yscales.push([this.yscale[0], this.yscale[1]]);
    }
    this.xscale = [x_scale[0], x_scale[1]];
    this.yscale = [y_scale[0], y_scale[1]];
    if (this.xRange) this.xRange.domain(this.xscale);
    if (this.yRange) this.yRange.domain(this.yscale);
    if (this.contour_plot) {
        if (this.contour_plot.clearCamera) this.contour_plot.clearCamera();
        this.contour_plot.setCamera_ppm(this.xscale[0], this.xscale[1], this.yscale[0], this.yscale[1]);
        this.contour_plot.drawScene();
    }
    this.transition_data();
    this.reset_axis();
    if (this.x_cross_section_plot) this.x_cross_section_plot.zoom_x(this.xscale);
    if (this.y_cross_section_plot) this.y_cross_section_plot.zoom_y(this.yscale);
};

/**
 * Zooms X.
 *
 * @param {any} x_ppm - X PPM
 */
plotit.prototype.zoom_x = function (x_ppm) {
    let self = this;
    if (!Array.isArray(x_ppm) || x_ppm.length < 2 || isNaN(x_ppm[0]) || isNaN(x_ppm[1])) return;
    this.xscale = [x_ppm[0], x_ppm[1]];
    if (Date.now() - self.lastCallTime_zoom_x > 1000) {
        if (Array.isArray(this.xscale) && Array.isArray(this.yscale)) {
            this.xscales.push([this.xscale[0], this.xscale[1]]);
            this.yscales.push([this.yscale[0], this.yscale[1]]);
        }
        self.lastCallTime_zoom_x = Date.now();
    }
    if (this.xRange) this.xRange.domain(this.xscale);
    if (this.contour_plot) {
        this.contour_plot.setCamera_ppm(this.xscale[0], this.xscale[1], this.yscale[0], this.yscale[1]);
        this.contour_plot.drawScene();
    }
    this.transition_data();
    this.reset_axis();
    this.send_scales_to_other_window();
};

/**
 * Zooms Y.
 *
 * @param {any} y_ppm - Y PPM
 */
plotit.prototype.zoom_y = function (y_ppm) {
    let self = this;
    if (!Array.isArray(y_ppm) || y_ppm.length < 2 || isNaN(y_ppm[0]) || isNaN(y_ppm[1])) return;
    this.yscale = [y_ppm[0], y_ppm[1]];
    if (Date.now() - self.lastCallTime_zoom_y > 1000) {
        if (Array.isArray(this.xscale) && Array.isArray(this.yscale)) {
            this.xscales.push([this.xscale[0], this.xscale[1]]);
            this.yscales.push([this.yscale[0], this.yscale[1]]);
        }
        self.lastCallTime_zoom_y = Date.now();
    }
    if (this.yRange) this.yRange.domain(this.yscale);
    if (this.contour_plot) {
        this.contour_plot.setCamera_ppm(this.xscale[0], this.xscale[1], this.yscale[0], this.yscale[1]);
        this.contour_plot.drawScene();
    }
    this.transition_data();
    this.reset_axis();
    this.send_scales_to_other_window();
};

/**
 * Pops zoom (Zoom back).
 */
plotit.prototype.popzoom = function () {
    while (this.xscales.length > 0) {
        let prev_x = this.xscales.pop();
        let prev_y = this.yscales.pop();
        if (Array.isArray(prev_x) && prev_x.length === 2 && !isNaN(prev_x[0]) && !isNaN(prev_x[1]) &&
            Array.isArray(prev_y) && prev_y.length === 2 && !isNaN(prev_y[0]) && !isNaN(prev_y[1])) {
            this.xscale = [prev_x[0], prev_x[1]];
            this.yscale = [prev_y[0], prev_y[1]];

            if (this.xRange) this.xRange.domain(this.xscale);
            if (this.yRange) this.yRange.domain(this.yscale);

            if (this.contour_plot) {
                if (this.contour_plot.clearCamera) this.contour_plot.clearCamera();
                this.contour_plot.setCamera_ppm(this.xscale[0], this.xscale[1], this.yscale[0], this.yscale[1]);
                this.contour_plot.drawScene();
            }

            this.transition_data();
            this.reset_axis();
            if (this.x_cross_section_plot) this.x_cross_section_plot.zoom_x(this.xscale);
            if (this.y_cross_section_plot) this.y_cross_section_plot.zoom_y(this.yscale);
            this.send_scales_to_other_window();
            this.sync_3d_views();
            return;
        }
    }
    // If zoom stack is exhausted or empty, reset to initial full view
    this.resetzoom();
};

/**
 * Resets zoom (Reset all zoom).
 * Can be called with explicit ranges [x1, x2], [y1, y2], or with 0 arguments.
 *
 * @param {Array<number>} [x] - Optional target X range [x1, x2]
 * @param {Array<number>} [y] - Optional target Y range [y1, y2]
 */
plotit.prototype.resetzoom = function (x, y) {
    let target_x = (Array.isArray(x) && x.length === 2 && !isNaN(x[0]) && !isNaN(x[1])) ? [x[0], x[1]] : null;
    let target_y = (Array.isArray(y) && y.length === 2 && !isNaN(y[0]) && !isNaN(y[1])) ? [y[0], y[1]] : null;

    if (!target_x) {
        if (Array.isArray(this.init_xscale) && this.init_xscale.length === 2 && !isNaN(this.init_xscale[0])) {
            target_x = [this.init_xscale[0], this.init_xscale[1]];
        } else if (Array.isArray(this.xscales) && this.xscales.length > 0 && Array.isArray(this.xscales[0])) {
            target_x = [this.xscales[0][0], this.xscales[0][1]];
        } else {
            let sInfo = Array.isArray(this.spectral_information) ? this.spectral_information[0] : this.spectral_information;
            let xs = (sInfo && sInfo.x_ppm_start !== undefined) ? sInfo.x_ppm_start : this.x_ppm_start;
            let xstep = (sInfo && sInfo.x_ppm_step !== undefined) ? sInfo.x_ppm_step : this.x_ppm_step;
            let nd = (sInfo && sInfo.n_direct !== undefined) ? sInfo.n_direct : this.n_direct;
            let xref = (sInfo && sInfo.x_ppm_ref !== undefined) ? sInfo.x_ppm_ref : (this.x_ppm_ref || 0);
            if (xs !== undefined && xstep !== undefined && nd) {
                target_x = [xs + xref, xs + xref + xstep * nd];
            }
        }
    }

    if (!target_y) {
        if (Array.isArray(this.init_yscale) && this.init_yscale.length === 2 && !isNaN(this.init_yscale[0])) {
            target_y = [this.init_yscale[0], this.init_yscale[1]];
        } else if (Array.isArray(this.yscales) && this.yscales.length > 0 && Array.isArray(this.yscales[0])) {
            target_y = [this.yscales[0][0], this.yscales[0][1]];
        } else {
            let sInfo = Array.isArray(this.spectral_information) ? this.spectral_information[0] : this.spectral_information;
            let ys = (sInfo && sInfo.y_ppm_start !== undefined) ? sInfo.y_ppm_start : this.y_ppm_start;
            let ystep = (sInfo && sInfo.y_ppm_step !== undefined) ? sInfo.y_ppm_step : this.y_ppm_step;
            let ni = (sInfo && sInfo.n_indirect !== undefined) ? sInfo.n_indirect : this.n_indirect;
            let yref = (sInfo && sInfo.y_ppm_ref !== undefined) ? sInfo.y_ppm_ref : (this.y_ppm_ref || 0);
            if (ys !== undefined && ystep !== undefined && ni) {
                target_y = [ys + yref, ys + yref + ystep * ni];
            }
        }
    }

    this.xscales = [];
    this.yscales = [];

    if (target_x && target_y) {
        this.xscale = [target_x[0], target_x[1]];
        this.yscale = [target_y[0], target_y[1]];

        if (this.xRange) this.xRange.domain(this.xscale);
        if (this.yRange) this.yRange.domain(this.yscale);

        if (this.contour_plot) {
            if (this.contour_plot.clearCamera) this.contour_plot.clearCamera();
            this.contour_plot.setCamera_ppm(this.xscale[0], this.xscale[1], this.yscale[0], this.yscale[1]);
            this.contour_plot.drawScene();
        }

        this.transition_data();
        this.reset_axis();
        if (this.x_cross_section_plot) this.x_cross_section_plot.zoom_x(this.xscale);
        if (this.y_cross_section_plot) this.y_cross_section_plot.zoom_y(this.yscale);
        this.send_scales_to_other_window();
        this.sync_3d_views();
    }
};

/**
 * Zooms out by 20%.
 */
plotit.prototype.zoomout = function () {
    if (!Array.isArray(this.xscale) || this.xscale.length < 2 || isNaN(this.xscale[0]) || isNaN(this.xscale[1]) ||
        !Array.isArray(this.yscale) || this.yscale.length < 2 || isNaN(this.yscale[0]) || isNaN(this.yscale[1])) {
        this.resetzoom();
        return;
    }

    if (!Array.isArray(this.xscales)) this.xscales = [];
    if (!Array.isArray(this.yscales)) this.yscales = [];
    this.xscales.push([this.xscale[0], this.xscale[1]]);
    this.yscales.push([this.yscale[0], this.yscale[1]]);

    var m1 = this.xscale[0];
    var m2 = this.xscale[1];
    var c = 0.1 * (m1 - m2);
    m1 = m1 + c;
    m2 = m2 - c;
    this.xscale = [m1, m2];

    var n1 = this.yscale[0];
    var n2 = this.yscale[1];
    var cy = 0.1 * (n1 - n2);
    n1 = n1 + cy;
    n2 = n2 - cy;
    this.yscale = [n1, n2];

    if (this.xRange) {
        this.xRange.domain(this.xscale);
        this.xscale = this.xRange.domain();
    }
    if (this.yRange) {
        this.yRange.domain(this.yscale);
        this.yscale = this.yRange.domain();
    }

    if (this.contour_plot) {
        if (this.contour_plot.clearCamera) this.contour_plot.clearCamera();
        this.contour_plot.setCamera_ppm(this.xscale[0], this.xscale[1], this.yscale[0], this.yscale[1]);
        this.contour_plot.drawScene();
    }

    this.transition_data();
    this.reset_axis();
    if (this.x_cross_section_plot) this.x_cross_section_plot.zoom_x(this.xscale);
    if (this.y_cross_section_plot) this.y_cross_section_plot.zoom_y(this.yscale);
    this.send_scales_to_other_window();
    this.sync_3d_views();
};



/**
 * Draw the plot, including the contour plot using webgl
 */

plotit.prototype.draw = function () {
    var self = this;

    this.$vis = d3.select(this.drawto);


    this.xRange = d3.scaleLinear().range([this.MARGINS.left, this.WIDTH - this.MARGINS.right])
        .domain(this.xscale);

    this.yRange = d3.scaleLinear().range([this.HEIGHT - this.MARGINS.bottom, this.MARGINS.top])
        .domain(this.yscale);

    /**
     * Because of nice. The domain may be changed. So we need to update xscale and yscale
     */
    this.xscale = this.xRange.domain();
    this.yscale = this.yRange.domain();


    this.xAxis = d3.axisBottom(this.xRange);
    this.yAxis = d3.axisLeft(this.yRange);


    this.lineFunc = d3.line()
        .x(function (d) { return self.xRange(d[0]); })
        .y(function (d) { return self.yRange(d[1]); })
        .curve(d3.curveBasis);


    this.$vis.selectAll('.xaxis').remove();
    this.$vis.selectAll('.yaxis').remove();
    this.$vis.selectAll('.xaxis2').remove();
    this.$vis.selectAll('.yaxis2').remove();
    this.$vis.selectAll('.x2-label-group').remove();
    this.$vis.selectAll('.y2-label-group').remove();
    this.$xAxis2_svg = null;
    this.$yAxis2_svg = null;
    this.$xLabel2Group = null;
    this.$yLabel2Group = null;
    this.xRange2 = null;
    this.yRange2 = null;
    this.xAxis2 = null;
    this.yAxis2 = null;


    this.$xAxis_svg = this.$vis.append('svg:g')
        .attr('class', 'xaxis')
        .attr('transform', 'translate(0,' + (this.HEIGHT - this.MARGINS.bottom) + ')');

    this.$yAxis_svg = this.$vis.append('svg:g')
        .attr('class', 'yaxis')
        .attr('transform', 'translate(' + (this.MARGINS.left) + ',0)');

    /**
     * Place holder vline and hline, not visible
     */
    this.hline_data = [[0.1, -1000], [0, -1000]];
    this.vline_data = [[-1000, 0], [-1000, 1]];
    this.$vis.selectAll(".hline").attr("d", self.lineFunc(self.hline_data));
    this.$vis.selectAll(".vline").attr("d", self.lineFunc(self.vline_data));

    this.reset_axis();

    // X Label
    const xLabelX = this.MARGINS.left + (this.WIDTH - this.MARGINS.left - this.MARGINS.right) / 2;
    const xLabelY = this.HEIGHT - this.MARGINS.bottom / 2 + this.fontsize / 2 + 15;

    this.$xLabelGroup = this.$vis.append("g")
        .attr("class", "x-label-group")
        .attr("transform", `translate(${xLabelX}, ${xLabelY})`)
        .call(d3.drag().on("drag", function (event) {
            const transform = d3.select(this).attr("transform");
            // Parse existing translate. Regex matched integers/floats
            const match = /translate\(([^,]+),([^)]+)\)/.exec(transform);
            if (match) {
                let x = parseFloat(match[1]);
                let y = parseFloat(match[2]);
                // Add delta
                x += event.dx;
                y += event.dy;
                d3.select(this).attr("transform", `translate(${x},${y})`);
            }
        }));

    this.$xLabelGroup.append("text")
        .attr("class", "xlabel")
        .attr("text-anchor", "middle")
        .attr("font-size", this.fontsize + "px")
        .attr("font-family", "Arial, Helvetica, sans-serif")
        .text(this.xlabel_text)
        .on("click", function (event) {
            let e = event || d3.event;
            self.handleLabelClick(e, this, false);
        });

    // Y Label
    const yLabelX = this.MARGINS.left / 2 - this.fontsize / 2 - 15;
    const yLabelY = this.HEIGHT / 2;

    this.$yLabelGroup = this.$vis.append("g")
        .attr("class", "y-label-group")
        .attr("transform", `translate(${yLabelX}, ${yLabelY}) rotate(-90)`)
        .call(d3.drag().on("drag", function (event) {
            const transform = d3.select(this).attr("transform");
            // Parse existing translate.
            const match = /translate\(([^,]+),([^)]+)\)/.exec(transform);
            if (match) {
                let x = parseFloat(match[1]);
                let y = parseFloat(match[2]);
                x += event.dx;
                y += event.dy;
                // Maintain rotation
                d3.select(this).attr("transform", `translate(${x},${y}) rotate(-90)`);
            }
        }));

    this.$yLabelGroup.append("text")
        .attr("class", "ylabel")
        .attr("text-anchor", "middle")
        .attr("font-size", this.fontsize + "px")
        .attr("font-family", "Arial, Helvetica, sans-serif")
        .text(this.ylabel_text)
        .on("click", function (event) {
            let e = event || d3.event;
            self.handleLabelClick(e, this, true);
        });


    this.clipId = "clip_" + this.drawto.replace(/[^a-zA-Z0-9]/g, "");
    this.$rect = this.$vis.append("defs").append("clipPath")
        .attr("id", this.clipId)
        .append("rect")
        .attr("x", this.MARGINS.left)
        .attr("y", this.MARGINS.top)
        .attr("width", Math.max(0, this.WIDTH - this.MARGINS.right - this.MARGINS.left))
        .attr("height", Math.max(0, this.HEIGHT - this.MARGINS.bottom - this.MARGINS.top));

    this.brush = d3.brush()
        .extent([[this.MARGINS.left, this.MARGINS.top], [Math.max(this.MARGINS.left, this.WIDTH - this.MARGINS.right), Math.max(this.MARGINS.top, this.HEIGHT - this.MARGINS.bottom)]])
        .on("end", this.brushend.bind(this));

    this.$brush_element = this.$vis.append("g")
        .attr("class", "brush")
        .call(this.brush);

    // Backward compatibility aliases for SPIN
    this.vis = this.$vis;
    this.rect = this.$rect;
    this.brush_element = this.$brush_element;
    this.x2 = this.$xAxis_svg;
    this.y2 = this.$yAxis_svg;


    /**
     * Tool tip for mouse move
     */
    this.$vis.on("mousemove", function (event) {

        if (self.cross_line_timeout) {
            clearTimeout(self.cross_line_timeout);
        }

        let spectra_source = self.get_spectra();
        let tooltip = self.tooldiv || null;
        if (!tooltip && typeof document !== 'undefined') {
            tooltip = document.getElementById("information_bar");
        }

        /**
         * Get the spectral index of the current spectral data
         * that we need to show the cross section, projection, and tool tip
        */
        let spe_index = self.current_spectral_index;
        if (spe_index < 0 || spe_index >= spectra_source.length) {
            // Update tooltip for SPIN or single-spectrum view
            if (tooltip) {
                let temp = (typeof d3 !== 'undefined' && d3.pointer) ? d3.pointer(event, self.$vis ? self.$vis.node() : undefined) : [event.offsetX, event.offsetY];
                let x_ppm_val = self.xRange ? self.xRange.invert(temp[0]) : 0;
                let y_ppm_val = self.yRange ? self.yRange.invert(temp[1]) : 0;
                let infor_el = self.get_infor_element(tooltip);
                if (infor_el) {
                    let cur_spec = self.spectrum || (spectra_source.length > 0 ? spectra_source[0] : null);
                    let b0_val = (cur_spec && (cur_spec.b0 || cur_spec.observed_frequency)) || self.b0 || null;
                    let frq1 = (cur_spec && cur_spec.frq1) || b0_val;
                    let frq2 = (cur_spec && cur_spec.frq2) || (b0_val ? (b0_val * 0.2514) : null);
                    let x_hz_str = frq1 ? (" (" + (x_ppm_val * frq1).toFixed(1) + " Hz)") : "";
                    let y_hz_str = frq2 ? (" (" + (y_ppm_val * frq2).toFixed(1) + " Hz)") : "";
                    infor_el.innerHTML = "x_ppm: " + x_ppm_val.toFixed(3) + x_hz_str + ", y_ppm: " + y_ppm_val.toFixed(2) + y_hz_str;
                } else if (typeof tooltip.html === 'function') {
                    tooltip.html(x_ppm_val.toFixed(3) + " " + y_ppm_val.toFixed(2))
                        .style("left", (event.pageX + 12) + "px")
                        .style("top", (event.pageY + 12) + "px")
                        .style("opacity", .9);
                }
                if (typeof tooltip.style === 'function') {
                    tooltip.style("opacity", 1.0);
                } else if (tooltip.style) {
                    tooltip.style.opacity = 1.0;
                }
            }
            return;
        }

        /**
         * Show current ppm at the top-right corner of the plot in a span element with id "infor" (child of tooldiv)
        */
        if (tooltip) {
            if (typeof tooltip.style === 'function') {
                tooltip.style("opacity", 1.0);
            } else if (tooltip.style) {
                tooltip.style.opacity = 1.0;
            }
        }
        let coordinates = (typeof d3 !== 'undefined' && d3.pointer)
            ? d3.pointer(event, self.$vis ? self.$vis.node() : undefined)
            : [event.offsetX, event.offsetY];
        let x_ppm = self.xRange.invert(coordinates[0]);
        let y_ppm = self.yRange.invert(coordinates[1]);

        let spectrum = spectra_source[spe_index];

        // Safety check for invalid spectrum object
        if (!spectrum || !spectrum.raw_data || spectrum.raw_data.length === 0) {
            let infor_el = self.get_infor_element(tooltip);
            if (infor_el) {
                infor_el.innerHTML = "x_ppm: " + x_ppm.toFixed(3) + ", y_ppm: " + y_ppm.toFixed(2);
            }
            return;
        }

        let y_pos = Math.floor((y_ppm - spectrum.y_ppm_ref - spectrum.y_ppm_start) / spectrum.y_ppm_step);
        let x_pos = Math.floor((x_ppm - spectrum.x_ppm_ref - spectrum.x_ppm_start) / spectrum.x_ppm_step);
        let data_height = 0.0; //default value if out of range
        let signal_to_noise = 0.0; //default value if out of range
        if (x_pos >= 0 && x_pos < spectrum.n_direct && y_pos >= 0 && y_pos < spectrum.n_indirect) {
            data_height = spectrum.raw_data[y_pos * spectrum.n_direct + x_pos];
            if (spectrum.noise_level !== 0) {
                signal_to_noise = data_height / spectrum.noise_level;
            }
        }

        // Calculate secondary Y axis value if secondary Y axis exists
        let y2_val = null;
        let y2_unit = "ppm";
        let y2_str = "";
        if (self.secondary_y_config) {
            y2_unit = self.secondary_y_config.unit || "ppm";
            if (self.yRange2 && typeof self.yRange2.invert === 'function') {
                y2_val = self.yRange2.invert(coordinates[1]);
            } else if (self.secondary_y_config.primary_range && self.secondary_y_config.secondary_range) {
                const pStart = self.secondary_y_config.primary_range[0];
                const pEnd = self.secondary_y_config.primary_range[1];
                const sStart = self.secondary_y_config.secondary_range[0];
                const sEnd = self.secondary_y_config.secondary_range[1];
                const denom = pEnd - pStart;
                if (Math.abs(denom) > 1e-9) {
                    y2_val = sStart + ((y_ppm - pStart) / denom) * (sEnd - sStart);
                }
            }
            if (y2_val !== null && !isNaN(y2_val)) {
                let tag = (y2_unit.toLowerCase() === 'hz') ? "y2_hz" : "y2_ppm";
                let valStr = (y2_unit.toLowerCase() === 'hz') ? y2_val.toFixed(1) : y2_val.toFixed(2);
                y2_str = ", " + tag + ": " + valStr;
            }
        }

        // Calculate secondary X axis value if secondary X axis exists
        let x2_val = null;
        let x2_unit = "ppm";
        let x2_str = "";
        if (self.secondary_x_config) {
            x2_unit = self.secondary_x_config.unit || "ppm";
            if (self.xRange2 && typeof self.xRange2.invert === 'function') {
                x2_val = self.xRange2.invert(coordinates[0]);
            } else if (self.secondary_x_config.primary_range && self.secondary_x_config.secondary_range) {
                const pStart = self.secondary_x_config.primary_range[0];
                const pEnd = self.secondary_x_config.primary_range[1];
                const sStart = self.secondary_x_config.secondary_range[0];
                const sEnd = self.secondary_x_config.secondary_range[1];
                const denom = pEnd - pStart;
                if (Math.abs(denom) > 1e-9) {
                    x2_val = sStart + ((x_ppm - pStart) / denom) * (sEnd - sStart);
                }
            }
            if (x2_val !== null && !isNaN(x2_val)) {
                let tag = (x2_unit.toLowerCase() === 'hz') ? "x2_hz" : "x2_ppm";
                let valStr = (x2_unit.toLowerCase() === 'hz') ? x2_val.toFixed(1) : x2_val.toFixed(2);
                x2_str = ", " + tag + ": " + valStr;
            }
        }

        const infor_el = self.get_infor_element(tooltip);
        if (self.hline_ppm !== null && self.vline_ppm !== null) {
            let x_distance = x_ppm - self.vline_ppm;
            let y_distance = y_ppm - self.hline_ppm;

            let x2_info = (x2_val !== null && !isNaN(x2_val))
                ? (", x2: " + ((x2_unit.toLowerCase() === 'hz') ? x2_val.toFixed(1) : x2_val.toFixed(2)) + " " + x2_unit)
                : "";
            let y2_info = (y2_val !== null && !isNaN(y2_val))
                ? (", y2: " + ((y2_unit.toLowerCase() === 'hz') ? y2_val.toFixed(1) : y2_val.toFixed(2)) + " " + y2_unit)
                : "";

            if (infor_el) {
                let b0_val = (spectrum && (spectrum.b0 || spectrum.observed_frequency)) || self.b0 || null;
                let frq1 = (spectrum && spectrum.frq1) || b0_val;
                let frq2 = (spectrum && spectrum.frq2) || (b0_val ? (b0_val * 0.2514) : null);
                infor_el.innerHTML
                    = "x: " + x_ppm.toFixed(3) + " ppm" + x2_info + ", y: " + y_ppm.toFixed(2) + " ppm" + y2_info + ", Inten: " + data_height.toExponential(2) + " ,S/N: " + signal_to_noise.toFixed(2) + "<br>"
                    + "x: " + x_distance.toFixed(3) + " ppm  " + (frq1 ? (x_distance * frq1).toFixed(3) + " Hz" : "")
                    + ", y: " + y_distance.toFixed(3) + " ppm  " + (frq2 ? (y_distance * frq2).toFixed(3) + " Hz" : "");
            }
        }
        else {
            if (infor_el) {
                let b0_val = (spectrum && (spectrum.b0 || spectrum.observed_frequency)) || self.b0 || null;
                let frq1 = (spectrum && spectrum.frq1) || b0_val;
                let frq2 = (spectrum && spectrum.frq2) || (b0_val ? (b0_val * 0.2514) : null);
                let x_hz_str = (frq1 && !x2_str) ? (" (" + (x_ppm * frq1).toFixed(1) + " Hz)") : "";
                let y_hz_str = (frq2 && !y2_str) ? (" (" + (y_ppm * frq2).toFixed(1) + " Hz)") : "";
                infor_el.innerHTML
                    = "x_ppm: " + x_ppm.toFixed(3) + " ppm" + x_hz_str + x2_str + ", y_ppm: " + y_ppm.toFixed(2) + " ppm" + y_hz_str + y2_str + ", Inten: " + data_height.toExponential(2) + " ,S/N: " + signal_to_noise.toFixed(2);
            }
        }
    });
    this.$vis.on("mousemove.magnifier", function (event) {
        if (!self.magnifying_glass || !self.contour_plot?.gl) return;
        const [x, y] = d3.pointer(event, this);
        const [left, right] = self.xRange.range();
        const [bottom, top] = self.yRange.range();
        if (x < left || x > right || y < top || y > bottom) {
            self.clear_magnifier();
            return;
        }
        const center = [self.xRange.invert(x), self.yRange.invert(y)];
        self.contour_plot.drawScene(0, true, center, self.magnifying_glass_ratio, self.magnifying_glass_size / 100);
    });
    this.$vis.on("mouseleave", function (d) {
        let tooltip = self.tooldiv || null;
        if (!tooltip && typeof document !== 'undefined') {
            tooltip = document.getElementById("information_bar");
        }
        if (tooltip) {
            let tipNode = (typeof tooltip.node === 'function') ? tooltip.node() : tooltip;
            let isFixedBar = (tipNode && tipNode.id === "information_bar") || (typeof tooltip.attr === 'function' && tooltip.attr("id") === "information_bar");
            if (!isFixedBar) {
                if (typeof tooltip.style === 'function') {
                    tooltip.style("opacity", 0.0);
                } else if (tooltip.style) {
                    tooltip.style.opacity = 0.0;
                }
            }
        }
        if (document.activeElement && typeof document.activeElement.blur === 'function') {
            document.activeElement.blur();
        }
        if (self.cross_line_timeout) {
            clearTimeout(self.cross_line_timeout);
        }
        self.clear_magnifier();
    });

    /**
     * Allow right click to set cross section when cross section is enabled
     */
    this.allow_right_click(this.b_show_cross_section);

    /**
     * Draw contour on the canvas, which is a background layer
     */
    if (typeof webgl_contour_plot !== 'undefined') {
        this.contour_plot = new webgl_contour_plot(this.drawto_contour);
        this.contour_plot.spectra = this.get_spectra();
        const source = this.$vis.node().parentElement;
        if (source.hasAttribute("data-magnifier-source")) {
            this.contour_plot.on_magnifier_draw = lens => this.draw_magnifier_overlay(source, lens);
        }
    } else {
        this.contour_plot = null;
    }

    self.setup_axis_pan();
    self.setup_axis_wheel();

    if (self.b_show_cross_section && self.x_cross_section_plot) {
        self.show_cross_section();
    } else if (self.b_show_projection && self.x_cross_section_plot) {
        self.show_projection();
    }
};

/**
 * Setups cross line from event.
 *
 * @param {any} event - Event
 */
plotit.prototype.setup_cross_line = function (event) {
    let self = this;
    let coordinates = (typeof d3 !== 'undefined' && d3.pointer)
        ? d3.pointer(event, self.$vis ? self.$vis.node() : undefined)
        : [event.offsetX, event.offsetY];
    let x_ppm = self.xRange.invert(coordinates[0]);
    let y_ppm = self.yRange.invert(coordinates[1]);

    /**
     * Send the cross line to other window
     */
    if (this.inter_window_channel) {
        this.inter_window_channel.postMessage({
            type: 'cross_line',
            y_ppm: y_ppm,
            x_ppm: x_ppm,
            peak_group: self.get_plot_group_value()
        });
    }

    const cs_radio = document.querySelector('input[name="select_plot_1d"][value="cross_section"]');
    if (cs_radio) cs_radio.checked = true;

    self.show_cross_section(x_ppm, y_ppm);
    self.sync_3d_views(true);
};


/**
 * Find the maximal spectrum point across current (or first valid) spectrum.
 * Returns { x_ppm, y_ppm, value, row, col } or null.
 */
plotit.prototype.get_maximal_spectrum_point = function () {
    let self = this;
    let spectra_source = self.get_spectra();
    let spec = null;
    if (self.current_spectral_index >= 0 && self.current_spectral_index < spectra_source.length) {
        spec = spectra_source[self.current_spectral_index];
    }
    if ((!spec || !spec.raw_data || spec.raw_data.length === 0) && spectra_source.length > 0) {
        for (let i = 0; i < spectra_source.length; i++) {
            if (spectra_source[i] && spectra_source[i].raw_data && spectra_source[i].raw_data.length > 0) {
                spec = spectra_source[i];
                break;
            }
        }
    }
    if (spec) {
        if (typeof spec.get_maximal_point === 'function') {
            let pt = spec.get_maximal_point();
            if (pt) return pt;
        }
        if (spec.maximal_point) {
            return spec.maximal_point;
        }
        if (spec.raw_data && spec.raw_data.length > 0 && spec.n_direct && spec.n_indirect) {
            let raw = spec.raw_data;
            let max_val = -Infinity;
            let max_idx = -1;
            for (let i = 0; i < raw.length; i++) {
                if (raw[i] > max_val) {
                    max_val = raw[i];
                    max_idx = i;
                }
            }
            if (max_idx !== -1) {
                let row = Math.floor(max_idx / spec.n_direct);
                let col = max_idx % spec.n_direct;
                let x_ppm = (spec.x_ppm_start || 0) + (spec.x_ppm_ref || 0) + col * (spec.x_ppm_step || 0);
                let y_ppm = (spec.y_ppm_start || 0) + (spec.y_ppm_ref || 0) + row * (spec.y_ppm_step || 0);
                return { x_ppm: x_ppm, y_ppm: y_ppm, value: max_val, row: row, col: col };
            }
        }
    }
    return null;
};

/**
 * Shows cross section for visible spectra (or single spectrum in manual phase correction / reprocessing mode).
 *
 * @param {number} [x_ppm] - X PPM (defaults to current vline_ppm or maximal spectrum point)
 * @param {number} [y_ppm] - Y PPM (defaults to current hline_ppm or maximal spectrum point)
 */
plotit.prototype.show_cross_section = function (x_ppm, y_ppm) {
    let self = this;

    self.b_show_cross_section = true;
    self.b_show_projection = false;

    let need_auto_loc = false;
    if (x_ppm === undefined || x_ppm === null) {
        if (self.vline_ppm !== null && self.vline_ppm !== undefined) {
            x_ppm = self.vline_ppm;
        } else {
            need_auto_loc = true;
        }
    }

    if (y_ppm === undefined || y_ppm === null) {
        if (self.hline_ppm !== null && self.hline_ppm !== undefined) {
            y_ppm = self.hline_ppm;
        } else {
            need_auto_loc = true;
        }
    }

    if (need_auto_loc) {
        let max_pt = self.get_maximal_spectrum_point();
        if (x_ppm === undefined || x_ppm === null) {
            x_ppm = (max_pt && max_pt.x_ppm !== undefined) ? max_pt.x_ppm : (self.xscale[0] + self.xscale[1]) / 2.0;
        }
        if (y_ppm === undefined || y_ppm === null) {
            y_ppm = (max_pt && max_pt.y_ppm !== undefined) ? max_pt.y_ppm : (self.yscale[0] + self.yscale[1]) / 2.0;
        }
    }

    self.vline_ppm = x_ppm;
    self.hline_ppm = y_ppm;

    if (self.x_cross_section_plot) self.x_cross_section_plot.set_cross_section_ppm(x_ppm);
    if (self.y_cross_section_plot) self.y_cross_section_plot.set_cross_section_ppm(y_ppm);

    const cs_radio = document.querySelector('input[name="select_plot_1d"][value="cross_section"]');
    if (cs_radio) cs_radio.checked = true;

    let spectra_source = self.get_spectra();
    let x_ppm_start = self.x_ppm_start + self.x_ppm_ref;
    let x_ppm_end = x_ppm_start + self.x_ppm_step * self.n_direct;
    let y_ppm_start = self.y_ppm_start + self.y_ppm_ref;
    let y_ppm_end = y_ppm_start + self.y_ppm_step * self.n_indirect;

    self.hline_data = [[x_ppm_start, y_ppm], [x_ppm_end, y_ppm]];
    if (self.$vis) {
        self.$vis.selectAll(".hline").remove();
        self.$vis.append("path")
            .attr("class", "hline")
            .attr("clip-path", "url(#" + self.clipId + ")")
            .attr("d", self.lineFunc(self.hline_data))
            .attr("stroke-width", 1)
            .attr("stroke", "green");

        self.vline_data = [[x_ppm, y_ppm_start], [x_ppm, y_ppm_end]];
        self.$vis.selectAll(".vline").remove();
        self.$vis.append("path")
            .attr("class", "vline")
            .attr("clip-path", "url(#" + self.clipId + ")")
            .attr("d", self.lineFunc(self.vline_data))
            .attr("stroke-width", 1)
            .attr("stroke", "green");
    }

    let cur_spec = (self.current_spectral_index >= 0 && self.current_spectral_index < spectra_source.length) ? spectra_source[self.current_spectral_index] : null;
    let reprocess_idx = (typeof self.current_reprocess_spectrum_index === "number")
        ? self.current_reprocess_spectrum_index
        : -1;
    let is_reprocessing_active = (reprocess_idx !== -1 && reprocess_idx === self.current_spectral_index);
    let is_single_fid = (spectra_source.length === 1 && cur_spec && (cur_spec.spectrum_origin == -2 || cur_spec.spectrum_origin == -1) && cur_spec.raw_data_ri && cur_spec.raw_data_ri.length > 0);

    if ((is_reprocessing_active || is_single_fid) && cur_spec && cur_spec.visible !== false) {
        self.setup_cross_line_from_ppm(x_ppm, y_ppm, self.current_spectral_index, 1);
        return;
    }

    if (self.x_cross_section_plot) self.x_cross_section_plot.clear_data();
    if (self.y_cross_section_plot) self.y_cross_section_plot.clear_data();

    let direct_min = Infinity;
    let direct_max = -Infinity;
    let indirect_min = Infinity;
    let indirect_max = -Infinity;
    let visible_count = 0;

    for (let i = 0; i < spectra_source.length; i++) {
        let spectrum = spectra_source[i];
        if (!spectrum) continue;
        if (spectrum.spectrum_origin > -3 && spectrum.visible !== false) {
            let added_any = false;

            // Direct dimension (horizontal, along x-axis) at row y_pos
            let y_pos = Math.floor((y_ppm - spectrum.y_ppm_ref - spectrum.y_ppm_start) / spectrum.y_ppm_step);
            if (y_pos >= 0 && y_pos < spectrum.n_indirect && spectrum.raw_data) {
                let data_ppm = new Array(spectrum.n_direct);
                for (let j = 0; j < spectrum.n_direct; j++) {
                    data_ppm[j] = spectrum.x_ppm_start + spectrum.x_ppm_ref + j * spectrum.x_ppm_step;
                }
                let data_height = spectrum.raw_data.slice(y_pos * spectrum.n_direct, (y_pos + 1) * spectrum.n_direct);
                for (let j = 0; j < data_height.length; j++) {
                    let v = data_height[j];
                    if (v > direct_max) direct_max = v;
                    if (v < direct_min) direct_min = v;
                }
                if (self.x_cross_section_plot) {
                    self.x_cross_section_plot.add_data([data_ppm, data_height], i, true);
                    added_any = true;
                }
            }

            // Indirect dimension (vertical, along y-axis) at col x_pos
            let x_pos = Math.floor((x_ppm - spectrum.x_ppm_ref - spectrum.x_ppm_start) / spectrum.x_ppm_step);
            if (x_pos >= 0 && x_pos < spectrum.n_direct && spectrum.raw_data) {
                let data_ppm2 = new Array(spectrum.n_indirect);
                for (let j = 0; j < spectrum.n_indirect; j++) {
                    data_ppm2[j] = spectrum.y_ppm_start + spectrum.y_ppm_ref + j * spectrum.y_ppm_step;
                }
                let data_height2 = new Array(spectrum.n_indirect);
                for (let j = 0; j < spectrum.n_indirect; j++) {
                    let v = spectrum.raw_data[j * spectrum.n_direct + x_pos];
                    data_height2[j] = v;
                    if (v > indirect_max) indirect_max = v;
                    if (v < indirect_min) indirect_min = v;
                }
                if (self.y_cross_section_plot) {
                    self.y_cross_section_plot.add_data([data_ppm2, data_height2], i, true);
                    added_any = true;
                }
            }

            if (added_any) {
                visible_count++;
            }
        }
    }

    if (visible_count > 0 && Number.isFinite(direct_min) && Number.isFinite(direct_max) && Number.isFinite(indirect_min) && Number.isFinite(indirect_max)) {
        if (direct_min >= direct_max) direct_max = direct_min + 1.0;
        if (indirect_min >= indirect_max) indirect_max = indirect_min + 1.0;
        if (self.x_cross_section_plot) self.x_cross_section_plot.zoom(self.xscale, [direct_min, direct_max]);
        if (self.y_cross_section_plot) self.y_cross_section_plot.zoom([indirect_min, indirect_max], self.yscale);
    } else {
        if (self.x_cross_section_plot) self.x_cross_section_plot.redraw();
        if (self.y_cross_section_plot) self.y_cross_section_plot.redraw();
    }
};


/**
 * Setups cross line from PPM.
 *
 * @param {any} x_ppm - X PPM
 * @param {any} y_ppm - Y PPM
 * @param {any} spectrum_index - Spectrum index
 * @param {any} flag_manual_phase_correction - Flag manual phase correction
 */
plotit.prototype.setup_cross_line_from_ppm = function (x_ppm, y_ppm, spectrum_index, flag_manual_phase_correction) {
    let self = this;
    if (spectrum_index === undefined || !flag_manual_phase_correction) {
        return self.show_cross_section(x_ppm, y_ppm);
    }
    let spectra_source = self.get_spectra();
    let spectrum = spectra_source[spectrum_index];

    if (!spectrum) return;

    if (x_ppm !== undefined && x_ppm !== null) {
        self.vline_ppm = x_ppm;
        if (self.x_cross_section_plot) self.x_cross_section_plot.set_cross_section_ppm(x_ppm);
    }
    if (y_ppm !== undefined && y_ppm !== null) {
        self.hline_ppm = y_ppm;
        if (self.y_cross_section_plot) self.y_cross_section_plot.set_cross_section_ppm(y_ppm);
    }

    if (flag_manual_phase_correction || self.b_show_cross_section) {
        /**
         * Show cross section along x-axis (direct dimension).
         */
        let current_vis_x_ppm_start = self.xscale[0];
        let current_vis_x_ppm_end = self.xscale[1];

        /**
         * However, current_vis_x_ppm_start and current_vis_x_ppm_end must both 
         * be within the range of spectrum.x_ppm_start to ...
         */
        if (current_vis_x_ppm_start > spectrum.x_ppm_start + spectrum.x_ppm_ref) {
            current_vis_x_ppm_start = spectrum.x_ppm_start + spectrum.x_ppm_ref;
        }
        if (current_vis_x_ppm_end < spectrum.x_ppm_start + spectrum.x_ppm_ref + spectrum.x_ppm_step * spectrum.n_direct) {
            current_vis_x_ppm_end = spectrum.x_ppm_start + spectrum.x_ppm_ref + spectrum.x_ppm_step * spectrum.n_direct;
        }

        let y_pos = Math.floor((y_ppm - spectrum.y_ppm_ref - spectrum.y_ppm_start) / spectrum.y_ppm_step);

        /**
         * if y_pos is out of range, do nothing and return
         */
        if (y_pos >= 0 && y_pos < spectrum.n_indirect) {
            /**
             * Get ppm values for the data
             */
            let data_ppm = [];
            for (let i = 0; i < spectrum.n_direct; i++) {
                data_ppm.push(spectrum.x_ppm_start + spectrum.x_ppm_ref + i * spectrum.x_ppm_step);
            }

            /**
             * Get the data from spectrum.raw_data, at row y_pos
             */
            let data_height = spectrum.raw_data.slice(y_pos * spectrum.n_direct, (y_pos + 1) * spectrum.n_direct);
            let data_height_i = [];
            /**
             * If spectrum.raw_data_ri is not empty 
             */
            if (spectrum.raw_data_ri && spectrum.raw_data_ri.length > 0 && flag_manual_phase_correction == 1) {
                data_height_i = spectrum.raw_data_ri.slice(y_pos * spectrum.n_direct, (y_pos + 1) * spectrum.n_direct);
            }

            /**
             * Get the maximum and minimum of the data_height
             */
            let data_max = 0.0;
            let data_min = 0.0;
            for (let i = 0; i < data_ppm.length; i++) {
                if (data_height[i] > data_max) {
                    data_max = data_height[i];
                }
                if (data_height[i] < data_min) {
                    data_min = data_height[i];
                }
            }
            if (data_min >= data_max) data_max = data_min + 1.0;

            /**
             * Draw cross section line plot on the cross_section_svg_x
             */
            if (self.x_cross_section_plot) {
                if (flag_manual_phase_correction == 1) {
                    self.x_cross_section_plot.zoom(self.xscale, [data_min, data_max]);
                    self.x_cross_section_plot.update_data([spectrum.x_ppm_start + spectrum.x_ppm_ref, spectrum.x_ppm_step, spectrum.n_direct],
                        [data_ppm, data_height, data_height_i]);
                }
                else {
                    self.x_cross_section_plot.zoom(self.xscale, [data_min, data_max]);
                    self.x_cross_section_plot.add_data([data_ppm, data_height], spectrum_index);
                }
            }
        }

        /**
         * Show cross section along y-axis (indirect dimension).
         */
        let current_vis_y_ppm_start = self.yscale[0];
        let current_vis_y_ppm_end = self.yscale[1];

        /**
         * Check ranges
         */
        if (current_vis_y_ppm_start > spectrum.y_ppm_start + spectrum.y_ppm_ref) {
            current_vis_y_ppm_start = spectrum.y_ppm_start + spectrum.y_ppm_ref;
        }
        if (current_vis_y_ppm_end < spectrum.y_ppm_start + spectrum.y_ppm_ref + spectrum.y_ppm_step * spectrum.n_indirect) {
            current_vis_y_ppm_end = spectrum.y_ppm_start + spectrum.y_ppm_ref + spectrum.y_ppm_step * spectrum.n_indirect;
        }

        let x_pos = Math.floor((x_ppm - spectrum.x_ppm_ref - spectrum.x_ppm_start) / spectrum.x_ppm_step);

        /**
         * if x_pos is out of range, do nothing and return
         */
        if (x_pos >= 0 && x_pos < spectrum.n_direct) {
            /**
             * Get ppm values for the data
             */
            let data_ppm = [];
            for (let i = 0; i < spectrum.n_indirect; i++) {
                data_ppm.push(spectrum.y_ppm_start + spectrum.y_ppm_ref + i * spectrum.y_ppm_step);
            }

            /**
             * Get the data from spectrum.raw_data, at column x_pos
             */
            let data_height = [];
            for (let i = 0; i < spectrum.n_indirect; i++) {
                data_height.push(spectrum.raw_data[i * spectrum.n_direct + x_pos]);
            }
            let data_height_i = [];
            /**
             * If spectrum.raw_data_ir is not empty 
             */
            if (spectrum.raw_data_ir && spectrum.raw_data_ir.length > 0) {
                for (let i = 0; i < spectrum.n_indirect; i++) {
                    data_height_i.push(spectrum.raw_data_ir[i * spectrum.n_direct + x_pos]);
                }
            }

            /**
             * Get max and min of data_height
             */
            let data_max = 0.0;
            let data_min = 0.0;
            for (let i = 0; i < data_ppm.length; i++) {
                if (data_height[i] > data_max) {
                    data_max = data_height[i];
                }
                if (data_height[i] < data_min) {
                    data_min = data_height[i];
                }
            }
            if (data_min >= data_max) data_max = data_min + 1.0;

            /**
             * Draw cross section line plot on the cross_section_svg_y
             */
            if (self.y_cross_section_plot) {
                if (flag_manual_phase_correction == 1) {
                    self.y_cross_section_plot.zoom([data_min, data_max], self.yscale);
                    self.y_cross_section_plot.update_data([spectrum.y_ppm_start + spectrum.y_ppm_ref, spectrum.y_ppm_step, spectrum.n_indirect],
                        [data_ppm, data_height, data_height_i]);
                }
                else {
                    self.y_cross_section_plot.zoom([data_min, data_max], self.yscale);
                    self.y_cross_section_plot.add_data([data_ppm, data_height], spectrum_index);
                }
            }
        }
    } //end of show cross section
}; //end of cross section

/**
 * Gets phase correction.
 */
plotit.prototype.get_phase_correction = function () {
    let self = this;
    let phase_direct = self.x_cross_section_plot ? self.x_cross_section_plot.get_phase_correction() : null;
    let phase_indirect = self.y_cross_section_plot ? self.y_cross_section_plot.get_phase_correction() : null;
    if (self.x_cross_section_plot) self.x_cross_section_plot.clear_phase_correction();
    if (self.y_cross_section_plot) self.y_cross_section_plot.clear_phase_correction();
    return [phase_direct, phase_indirect];
}

/**
 * Shows projection.
 */
plotit.prototype.show_projection = function () {

    let self = this;

    self.b_show_projection = true;
    self.b_show_cross_section = false;

    const proj_radio = document.querySelector('input[name="select_plot_1d"][value="projection"]');
    if (proj_radio) proj_radio.checked = true;

    if (self.$vis) {
        self.$vis.selectAll(".hline").remove();
        self.$vis.selectAll(".vline").remove();
    }

    /**
     * Clear the cross section plot
     */
    if (self.x_cross_section_plot) {
        self.x_cross_section_plot.set_cross_section_ppm(null);
        self.x_cross_section_plot.clear_data();
    }
    if (self.y_cross_section_plot) {
        self.y_cross_section_plot.set_cross_section_ppm(null);
        self.y_cross_section_plot.clear_data();
    }

    let direct_min = Infinity;
    let direct_max = -Infinity;
    let indirect_min = Infinity;
    let indirect_max = -Infinity;
    let visible_count = 0;

    let spectra_source = self.get_spectra();

    /**
     * Loop all spectrum, except unknown, removed and invisible
     */
    for (let spe_index = 0; spe_index < spectra_source.length; spe_index++) {
        let spec = spectra_source[spe_index];
        if (!spec) continue;
        if (spec.spectrum_origin > -3 && spec.visible !== false) //-4: unknown, -3: removed. -2: from fid, -1: from ft2
        {
            visible_count++;
            if (spec.projection_direct_min < direct_min) direct_min = spec.projection_direct_min;
            if (spec.projection_direct_max > direct_max) direct_max = spec.projection_direct_max;
            if (spec.projection_indirect_min < indirect_min) indirect_min = spec.projection_indirect_min;
            if (spec.projection_indirect_max > indirect_max) indirect_max = spec.projection_indirect_max;

            /**
             * data is an array of 2 numbers, [x_ppm, x_height]
             */
            let ppm = new Array(spec.n_direct);
            for (let i = 0; i < spec.n_direct; i++) {
                ppm[i] = spec.x_ppm_start + spec.x_ppm_ref + i * spec.x_ppm_step;
            }
            if (self.x_cross_section_plot) self.x_cross_section_plot.add_data([ppm, spec.projection_direct], spe_index, true);


            /**
             * data2 is an array of 2 numbers, [y_height,y_ppm]
             */
            let ppm2 = new Array(spec.n_indirect);
            for (let i = 0; i < spec.n_indirect; i++) {
                ppm2[i] = spec.y_ppm_start + spec.y_ppm_ref + i * spec.y_ppm_step;
            }
            if (self.y_cross_section_plot) self.y_cross_section_plot.add_data([ppm2, spec.projection_indirect], spe_index, true);
        }
    }

    if (visible_count > 0 && Number.isFinite(direct_min) && Number.isFinite(direct_max) && Number.isFinite(indirect_min) && Number.isFinite(indirect_max)) {
        if (direct_min >= direct_max) direct_max = direct_min + 1.0;
        if (indirect_min >= indirect_max) indirect_max = indirect_min + 1.0;
        if (self.x_cross_section_plot) self.x_cross_section_plot.zoom(self.xscale, [direct_min, direct_max]);
        if (self.y_cross_section_plot) self.y_cross_section_plot.zoom([indirect_min, indirect_max], self.yscale);
    } else {
        if (self.x_cross_section_plot) self.x_cross_section_plot.redraw();
        if (self.y_cross_section_plot) self.y_cross_section_plot.redraw();
    }
}

/**
 * Redraws 1d.
 */
plotit.prototype.redraw_1d = function () {
    if (this.x_cross_section_plot !== null) {
        this.x_cross_section_plot.redraw();
    }
    if (this.y_cross_section_plot !== null) {
        this.y_cross_section_plot.redraw();
    }
}

/**
 * Redraws contour.
 */
plotit.prototype.redraw_contour = function () {
    /**
     * Update webgl contour data.
     */
    this.contour_plot.set_data(
        this.spectral_information, /**spectral information */
        this.points, /** actual contour line data in Float32array */
        /**
         * Positive contour data
         */
        this.points_start,
        this.polygon_length,
        this.levels_length,
        this.colors,
        this.contour_lbs,
        /**
         * Negative contour data
         */
        this.points_start_negative,
        this.polygon_length_negative,
        this.levels_length_negative,
        this.colors_negative,
        this.contour_lbs_negative
    );

    if (this.contour_plot) {
        this.contour_plot.spectra = this.get_spectra();
        this.contour_plot.spectral_order = this.spectral_order;
    }

    /**
     * For SPIN multi-spectral overlays, only spectral_type hsqc, tocsy, and hsqcrecon (when enabled) are visible on main_plot
     */
    if (this.spectral_type && Array.isArray(this.spectral_type)) {
        this.contour_plot.visible = new Array(this.spectral_type.length).fill(0);
        let recon_val = (this.show_recon !== undefined) ? (this.show_recon ? 1 : 0) : 1;
        for (let i = 0; i < this.spectral_type.length; i++) {
            if (this.spectral_type[i] === 'hsqc' || this.spectral_type[i] === 'tocsy') {
                this.contour_plot.visible[i] = 1;
            } else if (this.spectral_type[i] === 'hsqcrecon') {
                this.contour_plot.visible[i] = recon_val;
            } else {
                this.contour_plot.visible[i] = 0;
            }
        }
    }

    this.contour_plot.setCamera_ppm(this.xscale[0], this.xscale[1], this.yscale[0], this.yscale[1]);
    this.contour_plot.drawScene();
}

/**
 * Updates cross section.
 *
 * @param {any} spe_index - Spe index
 * @param {any} flag - Flag
 */
plotit.prototype.update_cross_section = function (spe_index, flag) {
    /**
     * Only need to update when current cross section is the same as the spectral_index
     */
    if (this.current_spectral_index === spe_index) {
        let spectra_source = this.get_spectra();
        let spec = spectra_source[spe_index];
        if (!spec) return;

        if (flag === 0) {
            let ppm = [];
            for (let i = 0; i < spec.n_direct; i++) {
                ppm.push(spec.x_ppm_start + (spec.x_ppm_ref || 0) + i * spec.x_ppm_step);
            }
            if (this.x_cross_section_plot) this.x_cross_section_plot.update_ppm([spec.x_ppm_start + (spec.x_ppm_ref || 0), spec.x_ppm_step, spec.n_direct], ppm, spe_index);
        }
        else if (flag === 1) {
            let ppm2 = [];
            for (let i = 0; i < spec.n_indirect; i++) {
                ppm2.push(spec.y_ppm_start + (spec.y_ppm_ref || 0) + i * spec.y_ppm_step);
            }
            if (this.y_cross_section_plot) this.y_cross_section_plot.update_ppm([spec.y_ppm_start + (spec.y_ppm_ref || 0), spec.y_ppm_step, spec.n_indirect], ppm2, spe_index);
        }
    }
};

/**
 * Redraw contour plot with new order of spectra
 */
plotit.prototype.redraw_contour_order = function () {
    this.contour_plot.spectral_order = this.spectral_order;
    this.contour_plot.drawScene();
}

/**
 * Set lowest visible peak level
 */
plotit.prototype.set_peak_level = function (level) {
    this.peak_level = level;
}

/**
 * Sets peak level negative.
 *
 * @param {any} level - Level
 */
plotit.prototype.set_peak_level_negative = function (level) {
    this.peak_level_negative = level;
};

/**
 * Determines whether a peak is visible according to positive and negative cutoffs / peak levels.
 * Supports both SPIN format (peak.index, this.cutoff, this.cutoff_negative)
 * and COLMARvista format (peak.HEIGHT, this.peak_level, this.peak_level_negative).
 *
 * @param {object|number} peak_or_index - Peak object or index value
 * @returns {boolean}
 */
plotit.prototype.is_peak_visible = function (peak_or_index) {
    let val = (typeof peak_or_index === 'object' && peak_or_index !== null)
        ? (typeof peak_or_index.index !== 'undefined' ? peak_or_index.index : (typeof peak_or_index.HEIGHT !== 'undefined' ? peak_or_index.HEIGHT : peak_or_index.height))
        : peak_or_index;
    if (typeof val === 'undefined' || isNaN(val)) return true;

    let pos_cut = (this.cutoff > 0) ? this.cutoff : ((typeof this.peak_level !== 'undefined' && this.peak_level > 0) ? this.peak_level : 0);
    let neg_cut = (typeof this.cutoff_negative !== 'undefined' && this.cutoff_negative < 0)
        ? this.cutoff_negative
        : ((typeof this.peak_level_negative !== 'undefined' && this.peak_level_negative < 0)
            ? this.peak_level_negative
            : (pos_cut > 0 ? -pos_cut : 0));

    if (pos_cut > 0) {
        if (val > pos_cut) return true;
        if (val < neg_cut) return true;
        return false;
    }
    if (neg_cut < 0) {
        if (val < neg_cut || val > 0) return true;
        return false;
    }
    return true;
};

/**
 * Set peaks for the plot
 */
plotit.prototype.add_peaks = function (spectrum, flag, properties, peak_color_flag) {
    this.spectrum = spectrum;
    this.peak_flag = flag;
    this.peak_properties = properties;
    this.peak_color_flag = peak_color_flag;
    this.draw_peaks();
};

function has_peak_assignment(peak) {
    const assignment = typeof peak.ASS === "string" ? peak.ASS.trim() : "";
    return assignment.length > 0 && !/^peak\d*$/i.test(assignment);
}

/**
 * Update the plot's copies of the ASS column after editing or transferring assignments.
 * @param {Map<number, string>} assignmentsByIndex - Updated assignments keyed by peak INDEX.
 */
plotit.prototype.update_peak_assignments = function (assignmentsByIndex) {
    let self = this;
    let assignmentStatusChanged = false;
    for (const peaks of [self.new_peaks, self.visible_peaks]) {
        for (const peak of peaks) {
            const index = Number(peak.INDEX);
            if (assignmentsByIndex.has(index)) {
                const wasAssigned = has_peak_assignment(peak);
                peak.ASS = assignmentsByIndex.get(index);
                assignmentStatusChanged ||= wasAssigned !== has_peak_assignment(peak);
            }
        }
    }
    self.redraw_peaks();
    if (assignmentStatusChanged && self.refreshFilteredPeakLabels) {
        self.refreshFilteredPeakLabels();
        return;
    }

    /**
     * Update text on the plot
     */
    if (this.$peaks_text_svg !== null) {
        this.$peaks_text_svg
            .text(function (d) {
                if (typeof d[self.text_label] === "number") {
                    if (Number.isInteger(d[self.text_label]) && d[self.text_label] < 1000) {
                        return d[self.text_label].toFixed(0);
                    }
                    else if (d[self.text_label] > 1000) {
                        return d[self.text_label].toExponential(2);
                    }
                    else if (d[self.text_label] < 0.01) {
                        return d[self.text_label].toExponential(2);
                    }
                    else {
                        return d[self.text_label].toFixed(2);
                    }
                }
                else {
                    return d[self.text_label];
                }
            })
            .attr('dx', function (d) {
                /**
                 * Save the text width to d.text_width. to be used in the tick function
                 * to update line position
                 */
                d.text_width = this.getComputedTextLength();
                return -this.getComputedTextLength() / 2;
            });
    }

}

/**
 * Add peak labels to the plot. Only show the labels for the peaks that are visible
 * That is, this function need to be called after any zoom, pan, resize or contour level change to be valid
 */
plotit.prototype.update_peak_labels = function (flag, min_dis, max_dis, repulsive_force, peak_fontsize, color, label, skipUnassigned = true) {
    let self = this;
    const filterUnassigned = label === "ASS" && skipUnassigned;

    self.peak_fontsize = peak_fontsize;
    self.text_label = label;
    self.refreshFilteredPeakLabels = flag && filterUnassigned
        ? () => self.update_peak_labels(true, min_dis, max_dis, repulsive_force, peak_fontsize, color, label, skipUnassigned)
        : null;

    /**
     * In case of new simulation, stop the old one
     */
    if (this.sim != null) {
        this.sim.stop();
    }

    /**
     * A custom force to move text at relative (+20,-20) to the peak location.
     * @returns 
     */
    function text_force() {
        var strength = 0.1;

        /**
         * Forces.
         *
         * @param {any} alpha - Alpha
         */
        function force(alpha) {
            for (var i = 0; i < nodes.length; ++i) {
                let node = nodes[i];
                let distance1 = (self.xRange(node.X_PPM) - node.x);
                let distance2 = (self.yRange(node.Y_PPM) - node.y);
                let distance = Math.sqrt(distance1 * distance1 + distance2 * distance2);
                let force_amplitude = 0;
                if (distance > max_dis) {
                    force_amplitude = (distance - max_dis) * strength * alpha / distance;
                }
                else if (distance < min_dis) {
                    force_amplitude = (distance - min_dis) * strength * alpha / distance
                }
                let force_x = distance1 * force_amplitude;
                let force_y = distance2 * force_amplitude;

                node.vx += force_x;
                node.vy += force_y;
            }
        }

        force.initialize = function (_) {
            nodes = _;
        };

        return force;
    };


    /**
     * Avoids peaks.
     */
    function avoid_peaks() {
        let nodes;
        var strength = repulsive_force;

        /**
         * Require all nodes to avoid all peaks. Brute force method
         * @param {*} alpha 
         */
        function force(alpha) {
            for (let j = 0; j < nodes.length; j++) {
                let node = nodes[j];
                for (let i = 0; i < nodes.length; i++) {
                    if (i === j) {
                        continue;
                    }
                    let peak = nodes[i];
                    let distance1 = self.xRange(peak.X_PPM) - node.x;
                    let distance2 = self.yRange(peak.Y_PPM) - node.y;
                    let distance_square = distance1 * distance1 + distance2 * distance2;
                    if (distance_square < 40000) {
                        let force_amplitude = strength * alpha;
                        let force_x = distance1 * force_amplitude / distance_square;
                        let force_y = distance2 * force_amplitude / distance_square;

                        node.vx -= force_x;
                        node.vy -= force_y;
                    }
                }
            }

        }

        force.initialize = _ => nodes = _;
        return force;
    }

    /**
     * Boundarys force.
     */
    function boundary_force() {
        let nodes;
        var strength = 10.0;
        var buffer = 30.0;

        /**
         * Require all nodes to avoid all peaks. Brute force method
         * @param {*} alpha 
         */
        function force(alpha) {
            for (let j = 0; j < nodes.length; j++) {
                let node = nodes[j];
                /**
                 * if node is out of boundary, then apply a force to move it back
                 * Linear soft core repulsion with a buffer of 10 pixels
                 */
                if (node.x < self.MARGINS.left + buffer) {
                    node.vx -= strength * alpha * (node.x - self.MARGINS.left - buffer);
                }
                if (node.x > self.WIDTH - self.MARGINS.right - buffer) {
                    node.vx -= strength * alpha * (node.x - self.WIDTH + self.MARGINS.right + buffer);
                }
                if (node.y < self.MARGINS.top + buffer) {
                    node.vy -= strength * alpha * (node.y - self.MARGINS.top - buffer);
                }
                if (node.y > self.HEIGHT - self.MARGINS.bottom - buffer) {
                    node.vy -= strength * alpha * (node.y - self.HEIGHT + self.MARGINS.bottom + buffer);
                }
            }
        }

        /**
         * Strengths.
         *
         * @param {any} _ - Parameter.
         */
        function strength(_) {
            if (!arguments.length) return strength;
            strength = _;
            return force;
        }

        /**
         * Buffers.
         *
         * @param {any} _ - Parameter.
         */
        function buffer(_) {
            if (!arguments.length) return buffer;
            buffer = _;
            return force;
        }

        force.initialize = _ => nodes = _;
        return force;
    }

    /**
     * Get a subset of peaks that are visible. 
     * shallow copy of self.new_peaks
     */
    let visible_peaks = this.new_peaks.filter(function (d) {
        return d.X_PPM <= self.xscale[0]
            && d.X_PPM >= self.xscale[1]
            && d.Y_PPM <= self.yscale[0]
            && d.Y_PPM >= self.yscale[1]
            && (typeof d.HEIGHT === "undefined" || d.HEIGHT > self.peak_level || d.HEIGHT < self.peak_level_negative)
            && (!filterUnassigned || has_peak_assignment(d));
    });

    /**
     * Make a deep copy of visible_peaks to this.visible_peaks
     */
    this.visible_peaks = JSON.parse(JSON.stringify(visible_peaks));

    /**
    * Init new_peaks[i].x and y property for the force simulation
    */
    for (let i = 0; i < self.visible_peaks.length; i++) {
        self.visible_peaks[i].x = self.xRange(self.visible_peaks[i].X_PPM) + 20 * Math.random() - 10.0;
        self.visible_peaks[i].y = self.yRange(self.visible_peaks[i].Y_PPM) + 20 * Math.random() - 10.0;
    }

    self.$vis.selectAll('.peak_text').remove();
    self.$vis.selectAll('.peak_line').remove();
    self.$peaks_text_svg = null;

    if (flag == false) {
        return;
    }

    const peak_text_drag = d3.drag()
        .on("start", function () {
        })
        .on("drag", function (event, d) {
            /**
             * Update the x and y of the peak_text
             */
            d3.select(this).attr('x', event.x).attr('y', event.y);
            d.x = event.x;
            d.y = event.y;
            d.X_TEXT_PPM = self.xRange.invert(event.x);
            d.Y_TEXT_PPM = self.yRange.invert(event.y);
            /**
             * Also update the x1 and y1 of the peak_line_svg,
             */
        })
        .on("end", function (event, d) {
            /**
             * Start the simulation again
             */
            d.X_TEXT_PPM = self.xRange.invert(event.x);
            d.Y_TEXT_PPM = self.yRange.invert(event.y);
            self.sim.stop();
            self.sim.alpha(1.0).alphaMin(0.1).restart();
        });

    this.$peaks_text_svg = self.$vis.selectAll('.peak_text')
        .data(self.visible_peaks)
        .enter()
        .append('text')
        .attr('class', 'peak_text')
        .attr('font-size', peak_fontsize)
        .style('fill', function () {
            return self.peak_color;
        })
        .text(function (d) {
            if (typeof d[label] === "number") {
                if (Number.isInteger(d[label]) && d[label] < 1000) {
                    return d[label].toFixed(0);
                }
                else if (d[label] > 1000) {
                    return d[label].toExponential(2);
                }
                else if (d[label] < 0.01) {
                    return d[label].toExponential(2);
                }
                else {
                    return d[label].toFixed(2);
                }
            }
            else {
                return d[label];
            }
        })
        .attr('x', function (d) {
            return self.xRange(d.X_PPM);
        })
        .attr('y', function (d) {
            return self.yRange(d.Y_PPM);
        })
        .attr("clip-path", "url(#" + self.clipId + ")");

    /**
     * Update pos using dx,dy and save text length (width) to visible_peaks as well
     * to be used in drawing of line
     */
    this.$peaks_text_svg
        .attr('dx', function (d) {
            /**
             * Save the text width to d.text_width. to be used in the tick function
             * to update line position
             */
            d.text_width = this.getComputedTextLength();
            return -this.getComputedTextLength() / 2;
        })
        .attr('dy', function () {
            return 0.5 * peak_fontsize;
        });

    /**
     * Also add a line between peak and peak_text
     */
    this.$peak_line_svg = self.$vis.selectAll('.peak_line')
        .data(self.visible_peaks)
        .enter()
        .append('line')
        .attr('class', 'peak_line')
        .attr('stroke', color)
        /**
         * x1 and y1 is the peak label position
         */
        .attr('x1', function (d) {
            return d.x;
        })
        .attr('y1', function (d) {
            return d.y;
        })
        .attr('x2', function (d) {
            /**
             * x2 and y2 is the peak position
             */
            return self.xRange(d.X_PPM);
        })
        .attr('y2', function (d) {
            return self.yRange(d.Y_PPM);
        })
        .attr("clip-path", "url(#" + self.clipId + ")");

    self.$peaks_text_svg.call(peak_text_drag);

    /**
     * Add a force simulation
     */

    this.sim = d3.forceSimulation(self.visible_peaks)
        .force("near_peak", text_force())
        .force("inter_collide", d3.forceCollide().radius(40).strength(1).iterations(1))
        .force('exclude', d3.forceManyBody().strength(-10))
        .force("avoid", avoid_peaks())
        .force("boundary", boundary_force())
        .stop();
    ;


    this.sim.on("tick", () => {
        console.log(this.sim.alpha());
        self.$peaks_text_svg
            .attr("x", d => d.x)
            .attr("y", d => d.y)
            .attr('dx', function (d) {
                return -this.getComputedTextLength() / 2;
            })
            .attr('dy', function () {
                return 0.5 * peak_fontsize
            });

        /**
         * Need to update X_TEXT_PPM and Y_TEXT_PPM, so that reset_axis will work properly
         */
        this.visible_peaks.forEach(peak => {
            peak.X_TEXT_PPM = self.xRange.invert(peak.x);
            peak.Y_TEXT_PPM = self.yRange.invert(peak.y);
        });

        self.$peak_line_svg
            .attr('x1', function (d) {
                if (Math.abs(d.x - self.xRange(d.X_PPM)) > Math.abs(d.y - self.yRange(d.Y_PPM))) {
                    if (d.x > self.xRange(d.X_PPM)) {
                        return d.x - d.text_width / 2;
                    }
                    else {
                        return d.x + d.text_width / 2;
                    }
                }
                else {
                    return d.x;
                }
            })
            .attr('y1', function (d) {
                if (Math.abs(d.x - self.xRange(d.X_PPM)) > Math.abs(d.y - self.yRange(d.Y_PPM))) {
                    return d.y;
                }
                else {
                    if (d.y > self.yRange(d.Y_PPM)) {
                        return d.y - 0.5 * peak_fontsize;
                    }
                    else {
                        return d.y + 0.5 * peak_fontsize;
                    }
                }
            })
    });

    this.sim.on("end", () => {
        console.log("end");
    });

    this.sim.alphaMin(0.1).restart();

}

/**
 * Draw persistent center lines (crosshairs) at the center of the plot.
 * These are fixed reference lines like axes, independent of data.
 */
plotit.prototype.draw_center_lines = function (ppm_x, ppm_y) {
    let self = this;
    // console.log("draw_center_lines called", self.$vis ? "SVG exists" : "NO SVG", ppm_x, ppm_y);
    if (!self.$vis) return;

    // Use current scales to determine drawing bounds
    // Note: range() returns the pixel extent of the axis
    let x_range = self.xRange.range();
    let y_range = self.yRange.range();

    // Determine center position
    let x_center, y_center;

    if (ppm_x !== undefined && ppm_y !== undefined && ppm_x !== null && ppm_y !== null) {
        // Use provided PPM values
        x_center = self.xRange(ppm_x);
        y_center = self.yRange(ppm_y);
    } else {
        // Default to geometric center of the axis area
        x_center = (x_range[0] + x_range[1]) / 2;
        y_center = (y_range[0] + y_range[1]) / 2;
    }

    // --- Draw Horizontal Line ---
    let hline = self.$vis.selectAll(".center-hline").data([null]);

    hline.enter().append("line")
        .attr("class", "center-hline")
        .attr("clip-path", "url(#" + self.clipId + ")")
        .merge(hline)
        .attr("x1", x_range[0])
        .attr("x2", x_range[1])
        .attr("y1", y_center)
        .attr("y2", y_center)
        .attr("stroke-width", 1.5)
        .attr("stroke", "cyan")
        .attr("stroke-dasharray", "5,5");

    hline.exit().remove();

    // --- Draw Vertical Line ---
    let vline = self.$vis.selectAll(".center-vline").data([null]);

    vline.enter().append("line")
        .attr("class", "center-vline")
        .attr("clip-path", "url(#" + self.clipId + ")")
        .merge(vline)
        .attr("x1", x_center)
        .attr("x2", x_center)
        .attr("y1", y_range[0])
        .attr("y2", y_range[1])
        .attr("stroke-width", 1.5)
        .attr("stroke", "cyan")
        .attr("stroke-dasharray", "5,5");

    vline.exit().remove();
};

/**
 * Draw peaks on the plot
 */
plotit.prototype.draw_peaks = function () {
    let self = this;

    // COLMARvista mode (when spectrum has picked_peaks_object or fitted_peaks_object)
    if (self.spectrum && (self.peak_flag === 'picked' || self.peak_flag === 'fitted')) {
        let vis = self.$vis || self.vis;
        if (vis) vis.selectAll('.peak').remove();

        if (self.peak_flag === 'picked' && self.spectrum.picked_peaks_object) {
            this.new_peaks = self.spectrum.picked_peaks_object.get_selected_columns(self.peak_properties);
        } else if (self.spectrum.fitted_peaks_object) {
            this.new_peaks = self.spectrum.fitted_peaks_object.get_selected_columns(self.peak_properties);
        } else {
            this.new_peaks = [];
        }

        for (let i = 0; i < self.new_peaks.length; i++) {
            self.new_peaks[i].radius = 10.0;
        }

        if (vis) {
            this.$peaks_svg = vis.selectAll('.peak')
                .data(self.new_peaks)
                .enter()
                .append('circle')
                .attr('class', 'peak')
                .attr('cx', function (d) { return self.xRange(d.X_PPM); })
                .attr('cy', function (d) { return self.yRange(d.Y_PPM); })
                .attr("clip-path", "url(#" + (self.clipId || "clip") + ")");
            self.redraw_peaks();
        }
        return;
    }

    // SPIN mode (PointData peak list)
    this.realdata = [];
    if (this.PointData) {
        for (var i = 0; i < this.PointData.length; i++) {
            if (this.is_peak_visible(this.PointData[i]))
                this.realdata.push(this.PointData[i]);
        }
    }
    if (this.preparedata) this.preparedata();

    let vis = this.$vis || this.vis;
    if (vis) {
        let clipUrl = this.clipId ? ("url(#" + this.clipId + ")") : "url(#clip)";
        vis.selectAll(".point").remove();
        vis.selectAll(".point")
            .data(this.realdata)
            .enter().append("circle")
            .attr("class", "point")
            .attr("clip-path", clipUrl)
            .attr("r", 4.0)
            .attr("fill-opacity", 0.0)
            .attr("stroke", "blue")
            .attr("stroke-width", "1")
            .style("opacity", (typeof this.show_peak !== 'undefined') ? this.show_peak : 1)
            .attr("cx", function (d) { return d.x; })
            .attr("cy", function (d) { return d.y; });

        vis.selectAll(".point_match").remove();
    }

    if (this.text) this.text();

    var bts = document.getElementsByClassName("compound_button");
    for (var i = 0; i < bts.length; i++) {
        bts[i].style.display = "none";
    }

    this.data1 = [];
    this.data2 = [];
};

/**
 * Add extra peaks to be visualized on top of the plot
 * @param {Array} peaks - Array of peak objects {x, y, symbol, color, size, fill}
 */
plotit.prototype.add_extra_peaks = function (peaks) {
    this.extra_peaks = peaks;
    this.draw_extra_peaks();
};

/**
 * Draw extra peaks (theoretical peaks) from this.extra_peaks
 */
plotit.prototype.draw_extra_peaks = function () {
    let self = this;

    // Create group if not exists
    if (!this.$extra_peaks_group) {
        this.$extra_peaks_group = this.$vis.append('g').attr('class', 'extra-peaks-group');
    }

    // Bind data
    let selection = this.$extra_peaks_group.selectAll('.extra-peak')
        .data(this.extra_peaks);

    // Remove old
    selection.exit().remove();

    // Add new
    let enter = selection.enter().append('path')
        .attr('class', 'extra-peak')
        .attr("clip-path", "url(#" + self.clipId + ")");

    // Update all
    enter.merge(selection)
        .attr('d', function (d) {
            let cx = self.xRange(d.x);
            let cy = self.yRange(d.y);
            let r = d.size || 5;

            if (d.symbol === 'square') {
                return `M${cx - r},${cy - r} L${cx + r},${cy - r} L${cx + r},${cy + r} L${cx - r},${cy + r} Z`;
            } else if (d.symbol === 'cross') { // X shape
                return `M${cx - r},${cy - r} L${cx + r},${cy + r} M${cx + r},${cy - r} L${cx - r},${cy + r}`;
            } else { // 'circle' or default
                // Draw circle path
                return `M${cx},${cy} m${-r},0 a${r},${r} 0 1,0 ${r * 2},0 a${r},${r} 0 1,0 ${-r * 2},0`;
            }
        })
        .attr('stroke', function (d) { return d.color || 'red'; })
        .attr('stroke-width', 2)
        .attr('fill', function (d) { return d.fill ? (d.color || 'red') : 'none'; })
        .attr('visibility', function (d) {
            // Check boundaries
            if (d.x > self.xscale[0] && d.x < self.xscale[1] && // Note: xscale might be inverted
                ((self.xscale[0] < self.xscale[1] && d.x > self.xscale[0] && d.x < self.xscale[1]) ||
                    (self.xscale[0] > self.xscale[1] && d.x < self.xscale[0] && d.x > self.xscale[1]))) {
                // X invisible? D3 clip path handles it mostly.
            }
            return "visible";
        });
};

/**
 * Display the assignment transfer preview with labeled diamonds and match arrows.
 * @param {Array<{label: string, x: number, y: number, matched: boolean, peak_x?: number, peak_y?: number}>} items 
 */
plotit.prototype.show_assignment_overlay = function (items) {
    this.assignment_overlay_data = items || [];
    this.draw_assignment_overlay();
};

/**
 * Remove assignment transfer preview overlay from 2D plot
 */
plotit.prototype.clear_assignment_overlay = function () {
    this.assignment_overlay_data = [];
    if (this.$assignment_overlay_group) {
        this.$assignment_overlay_group.selectAll('*').remove();
    }
};

/**
 * Draw or update the assignment transfer preview overlay
 */
plotit.prototype.draw_assignment_overlay = function () {
    let self = this;
    if (!this.assignment_overlay_data || this.assignment_overlay_data.length === 0) {
        if (this.$assignment_overlay_group) {
            this.$assignment_overlay_group.selectAll('*').remove();
        }
        return;
    }

    if (!this.$assignment_overlay_group) {
        this.$assignment_overlay_group = this.$vis.append('g').attr('class', 'assignment-overlay-group');
    }

    const displayedAssignments = this.show_matched_assignments
        ? this.assignment_overlay_data
        : this.assignment_overlay_data.filter(d => !d.matched);

    let defs = this.$vis.select("defs");
    if (defs.empty()) {
        defs = this.$vis.append("defs");
    }
    let markerId = "assign_arrow_" + (this.clipId || "main");
    if (defs.select("#" + markerId).empty()) {
        defs.append("marker")
            .attr("id", markerId)
            .attr("viewBox", "0 0 10 10")
            .attr("refX", 7)
            .attr("refY", 5)
            .attr("markerWidth", 6)
            .attr("markerHeight", 6)
            .attr("orient", "auto")
            .append("path")
            .attr("d", "M 0 1.5 L 8 5 L 0 8.5 z")
            .attr("fill", "#1565c0");
    }

    // 1. Draw arrows connecting incoming assignment position (x, y) to matched peak position (peak_x, peak_y)
    let matchedData = displayedAssignments.filter(d => d.matched && d.peak_x !== undefined && d.peak_y !== undefined);

    let arrowSel = this.$assignment_overlay_group.selectAll('.assignment-arrow')
        .data(matchedData, function (d) { return d.label; });

    arrowSel.exit().remove();

    let arrowEnter = arrowSel.enter().append('line')
        .attr('class', 'assignment-arrow')
        .attr("clip-path", "url(#" + self.clipId + ")")
        .attr('stroke', '#1565c0')
        .attr('stroke-width', 1.8)
        .attr('marker-end', 'url(#' + markerId + ')');

    arrowEnter.merge(arrowSel)
        .attr('x1', function (d) { return self.xRange(d.x); })
        .attr('y1', function (d) { return self.yRange(d.y); })
        .attr('x2', function (d) {
            let x1 = self.xRange(d.x);
            let y1 = self.yRange(d.y);
            let x2 = self.xRange(d.peak_x);
            let y2 = self.yRange(d.peak_y);
            let dist = Math.hypot(x2 - x1, y2 - y1);
            if (dist > 3) {
                let ux = (x2 - x1) / dist;
                return x2 - ux * 2;
            }
            return x2;
        })
        .attr('y2', function (d) {
            let x1 = self.xRange(d.x);
            let y1 = self.yRange(d.y);
            let x2 = self.xRange(d.peak_x);
            let y2 = self.yRange(d.peak_y);
            let dist = Math.hypot(x2 - x1, y2 - y1);
            if (dist > 3) {
                let uy = (y2 - y1) / dist;
                return y2 - uy * 2;
            }
            return y2;
        })
        .attr('visibility', function (d) {
            let x1 = self.xRange(d.x);
            let y1 = self.yRange(d.y);
            let x2 = self.xRange(d.peak_x);
            let y2 = self.yRange(d.peak_y);
            return (Math.hypot(x2 - x1, y2 - y1) < 2) ? "hidden" : "visible";
        });

    // 2. Draw incoming assignment symbols (Diamond: ◇)
    let peakSel = this.$assignment_overlay_group.selectAll('.assignment-peak')
        .data(displayedAssignments, function (d) { return d.label; });

    peakSel.exit().remove();

    let peakEnter = peakSel.enter().append('path')
        .attr('class', 'assignment-peak')
        .attr("clip-path", "url(#" + self.clipId + ")");

    peakEnter.append('title');

    peakEnter.merge(peakSel)
        .attr('d', function (d) {
            let cx = self.xRange(d.x);
            let cy = self.yRange(d.y);
            let r = 6.5; // Diamond radius
            return `M ${cx} ${cy - r} L ${cx + r} ${cy} L ${cx} ${cy + r} L ${cx - r} ${cy} Z`;
        })
        .attr('stroke', function (d) {
            return d.matched ? '#1565c0' : '#f57c00'; // Blue for matched, amber for unmatched
        })
        .attr('stroke-width', 2)
        .attr('stroke-dasharray', function (d) {
            return d.matched ? null : '2,2';
        })
        .attr('fill', function (d) {
            return d.matched ? 'rgba(33, 150, 243, 0.3)' : 'rgba(255, 152, 0, 0.25)';
        })
        .select('title')
        .text(function (d) {
            let statusStr = d.matched
                ? `→ Matched Peak: (${d.peak_x.toFixed(3)}, ${d.peak_y.toFixed(3)} ppm)`
                : `(Unmatched - exceeds cutoff)`;
            return `Assignment: ${d.label}\nIncoming Position: (${d.x.toFixed(3)}, ${d.y.toFixed(3)} ppm)\n${statusStr}`;
        });

    const [left, right] = self.xRange.range();
    const [bottom, top] = self.yRange.range();
    const visibleAssignments = displayedAssignments.filter(d => {
        const x = self.xRange(d.x);
        const y = self.yRange(d.y);
        return x >= left && x <= right && y >= top && y <= bottom;
    });
    const labelGap = 10;
    const labels = this.$assignment_overlay_group.selectAll('.assignment-label')
        .data(visibleAssignments)
        .join('text')
        .attr('class', 'assignment-label')
        .attr('clip-path', 'url(#' + self.clipId + ')')
        .attr('pointer-events', 'none')
        .attr('font-size', 12)
        .attr('font-weight', 'bold')
        .attr('dominant-baseline', 'middle')
        .attr('fill', d => d.matched ? '#1565c0' : '#9a4700')
        .attr('stroke', '#fff')
        .attr('stroke-width', 2)
        .attr('stroke-linejoin', 'round')
        .attr('paint-order', 'stroke')
        .text(d => d.label)
        .raise();

    const labelWidths = labels.nodes().map(node => node.getComputedTextLength());
    const fitsOnRight = (d, i) => self.xRange(d.x) + labelGap + labelWidths[i] <= right;
    labels
        .attr('text-anchor', (d, i) => fitsOnRight(d, i) ? 'start' : 'end')
        .attr('x', (d, i) => self.xRange(d.x) + (fitsOnRight(d, i) ? labelGap : -labelGap))
        .attr('y', d => self.yRange(d.y));
};


/**
 * Draw a bounding box on the 2D plot
 * @param {Number} x0 - Starting X PPM coordinate
 * @param {Number} x1 - Ending X PPM coordinate
 * @param {Number} y0 - Starting Y PPM coordinate
 * @param {Number} y1 - Ending Y PPM coordinate
 * @param {String} color - Color of the bounding box
 */
plotit.prototype.draw_bounding_box = function (x0, x1, y0, y1, color = 'red') {
    let self = this;

    if (arguments.length > 0) {
        if (x0 === undefined) {
            this.bounding_box_data = null;
        } else {
            this.bounding_box_data = { x0: x0, x1: x1, y0: y0, y1: y1, color: color };
        }
    }

    // Create group if not exists
    if (!this.$bounding_box_group) {
        this.$bounding_box_group = this.$vis.append('g').attr('class', 'bounding-box-group');
    }

    // Bind data (1 item if defined, else 0)
    let box_data = [];
    if (this.bounding_box_data) {
        box_data.push(this.bounding_box_data);
    }

    let selection = this.$bounding_box_group.selectAll('.bounding-box-rect')
        .data(box_data);

    selection.exit().remove();

    let enter = selection.enter().append('rect')
        .attr('class', 'bounding-box-rect')
        .attr("clip-path", "url(#" + self.clipId + ")")
        .attr('fill', 'none')
        .attr('stroke-width', 2);

    enter.merge(selection)
        .attr('x', function (d) { return Math.min(self.xRange(d.x0), self.xRange(d.x1)); })
        .attr('y', function (d) { return Math.min(self.yRange(d.y0), self.yRange(d.y1)); })
        .attr('width', function (d) { return Math.abs(self.xRange(d.x1) - self.xRange(d.x0)); })
        .attr('height', function (d) { return Math.abs(self.yRange(d.y1) - self.yRange(d.y0)); })
        .attr('stroke', function (d) { return d.color; });
};

/**
 * Draw or update a cross marker to label a selected peak at (x_ppm, y_ppm)
 * @param {number} [x_ppm]
 * @param {number} [y_ppm]
 */
plotit.prototype.draw_selected_peak_cross = function (x_ppm, y_ppm) {
    let self = this;
    if (x_ppm !== undefined && y_ppm !== undefined && x_ppm !== null && y_ppm !== null) {
        self.selected_peak_cross_pos = { x_ppm: x_ppm, y_ppm: y_ppm };
    }
    if (!self.selected_peak_cross_pos) {
        self.remove_selected_peak_cross();
        return;
    }

    if (!self.$vis) return;

    let cx = self.xRange(self.selected_peak_cross_pos.x_ppm);
    let cy = self.yRange(self.selected_peak_cross_pos.y_ppm);

    if (isNaN(cx) || isNaN(cy)) return;

    let arm = Math.max(16, (self.peak_size || 4) + 10);

    if (!self.$selected_peak_cross_group) {
        self.$selected_peak_cross_group = self.$vis.append("g")
            .attr("class", "selected-peak-cross-group")
            .attr("clip-path", "url(#" + self.clipId + ")")
            .style("pointer-events", "none");
    }

    self.$selected_peak_cross_group.selectAll("*").remove();

    let lines = [
        { x1: cx - arm, y1: cy, x2: cx + arm, y2: cy },
        { x1: cx, y1: cy - arm, x2: cx, y2: cy + arm }
    ];

    // High contrast white halo lines underneath
    lines.forEach(l => {
        self.$selected_peak_cross_group.append("line")
            .attr("class", "selected-peak-cross-halo")
            .attr("x1", l.x1)
            .attr("y1", l.y1)
            .attr("x2", l.x2)
            .attr("y2", l.y2)
            .attr("stroke", "white")
            .attr("stroke-width", 4)
            .attr("stroke-linecap", "square");
    });

    // Foreground lines
    let cross_color = self.peak_color || "#ff0000";
    lines.forEach(l => {
        self.$selected_peak_cross_group.append("line")
            .attr("class", "selected-peak-cross-line")
            .attr("x1", l.x1)
            .attr("y1", l.y1)
            .attr("x2", l.x2)
            .attr("y2", l.y2)
            .attr("stroke", cross_color)
            .attr("stroke-width", 2)
            .attr("stroke-linecap", "square");
    });
};

/**
 * Remove the selected peak cross from the plot
 */
plotit.prototype.remove_selected_peak_cross = function () {
    let self = this;
    self.selected_peak_cross_pos = null;
    if (self.$selected_peak_cross_group) {
        self.$selected_peak_cross_group.selectAll("*").remove();
    }
};


/**
 * Function to allow clicking on peaks, to pop up a window with peak information
 * @param {boolean} flag: true to allow clicking on peaks, false to disable
 * 
 */
plotit.prototype.allow_hover_on_peaks = function (flag) {
    let self = this;
    let timeout_id = null;

    if (flag === true) {
        self.$vis.selectAll('.peak').on('mouseover', function (event, d) {
            /**
             * Show a window with peak information
             * 1. get current cursor position (relative to the window, not the plot)
             */
            let x = event.clientX + 20;
            let y = event.clientY + 20;
            /**
             * Move the div #peak_information_div to the cursor position as absolute position
             * set display to block. 
             */
            let peak_information_div = document.getElementById('peak_information_div');
            if (peak_information_div) {
                peak_information_div.style.display = 'block';
                peak_information_div.style.left = x + 'px';
                peak_information_div.style.top = y + 'px';
            }

            /**
             * self.pseudo3d_plane_y_value is something line Z_A0, Z_A1, Z_A2 ....
             * and Z_A1_STD, Z_A2_STD, Z_A3_STD .... (no Z_A0_STD!)
             * Separate them into two arrays
             * self.pseudo3d_plane_y_value is the first one
             * self.pseudo3d_plane_y_std_value is the second one
             */
            let pseudo3d_plane_y_value = [];
            let pseudo3d_plane_y_std_value = [];
            for (let i = 0; i < self.pseudo3d_plane_y_value.length; i++) {
                if (self.pseudo3d_plane_y_value[i].endsWith('_STD')) {
                    pseudo3d_plane_y_std_value.push(self.pseudo3d_plane_y_value[i]);
                }
                else {
                    pseudo3d_plane_y_value.push(self.pseudo3d_plane_y_value[i]);
                }
            }


            /**
             * Generate a data array of {x,y} pair for the fitting plot where
             * x is this.pseudo3d_plane_value
             * y is d[this.pseudo3d_plane_y_value]
             */

            let data = [];
            if (pseudo3d_plane_y_std_value.length === pseudo3d_plane_y_value.length - 1) {
                data = [{
                    x: 0,
                    y: Math.log(d[pseudo3d_plane_y_value[0]]),
                    y_std: 0,
                }];
                for (let i = 1; i < self.pseudo3d_plane_value.length; i++) {
                    let y_value = Math.log(d[pseudo3d_plane_y_value[i]]);
                    let y_value_std = Math.log(d[pseudo3d_plane_y_value[i]] + d[pseudo3d_plane_y_std_value[i - 1]]) - y_value;
                    data.push({ x: self.pseudo3d_plane_value[i], y: y_value, y_std: y_value_std });
                }
            }
            /**
             * Else, there is no STD value. 
             */
            else {
                data = [{
                    x: 0,
                    y: Math.log(d[pseudo3d_plane_y_value[0]]),
                }];
                for (let i = 1; i < self.pseudo3d_plane_value.length; i++) {
                    let y_value = Math.log(d[pseudo3d_plane_y_value[i]]);
                    data.push({ x: self.pseudo3d_plane_value[i], y: y_value });
                }
            }

            let slope = d.DOSY * self.pseudo3d_slope_factor; // slope of the line, negative because DOSY is in ms and we want to plot it in log scale

            const data2 = [
                { x: 0, y: 0 },
                { x: data[data.length - 1].x, y: slope * data[data.length - 1].x } // line end point
            ];


            /**
             * Remove (if any) previous drawing
             */
            const p3d_el = document.getElementById("pseudo3d_fitting_plot");
            if (p3d_el) {
                p3d_el.innerHTML = "";

                const FittingPlotClass = self.fitting_plot_class;
                if (FittingPlotClass) {
                    const plot = new FittingPlotClass('#pseudo3d_fitting_plot', {
                        width: 400,
                        height: 300,
                        xLabel: self.pseudo3d_x_label,
                        yLabel: self.pseudo3d_y_label,
                    });

                    plot.draw_scatter(data);
                    plot.draw_line(data2);

                    /**
                     * If d.DOSY_STD is defined, then add two lines with slope = (d.DOSY+-d.DOSY_STD) * self.pseudo3d_slope_factor
                     */
                    if (typeof d.DOSY_STD !== "undefined") {
                        const data3 = [
                            { x: 0, y: 0 },
                            { x: data[data.length - 1].x, y: (slope + d.DOSY_STD * self.pseudo3d_slope_factor) * data[data.length - 1].x } // line end point
                        ];
                        const data4 = [
                            { x: 0, y: 0 },
                            { x: data[data.length - 1].x, y: (slope - d.DOSY_STD * self.pseudo3d_slope_factor) * data[data.length - 1].x } // line end point
                        ];
                        plot.draw_line(data3);
                        plot.draw_line(data4);
                    }
                }
            }


            peak_information_div.style.display = 'block';
            clearTimeout(timeout_id); // clear the timeout if any
        })
            .on('mouseout', function () {
                /**
                 * Hide the div #peak_information_div after 5 seconds
                 */
                timeout_id = setTimeout(function () {
                    let peak_information_div = document.getElementById('peak_information_div');
                    if (peak_information_div) peak_information_div.style.display = 'none';
                }, 5000);
            });
    }
    else {
        self.$vis.selectAll('.peak').on('mouseover', null);
        self.$vis.selectAll('.peak').on('mouseout', null);
    }
};

/**
 * Function to allow right click on plot to set up cross line location
 * @param {*} flag: true to allow right click, false to disable.
 * For both case, we will disable the default right click menu
 */
plotit.prototype.allow_right_click = function (flag) {
    let self = this;
    if (flag === true) {
        self.$vis.on('contextmenu', function (event) {
            event.preventDefault();
            self.setup_cross_line(event);
        });
    }
    else {
        self.$vis.on('contextmenu', function (event) {
            event.preventDefault();
        });
    }
};

/**
 * Enable right-click to move the clicked location to the center of the plot view.
 * @param {boolean} [flag=true] - True to enable right-click recentering, false to only suppress menu.
 */
plotit.prototype.enable_right_click_center = function (flag = true) {
    let self = this;
    if (!self.$vis) return;
    if (!flag) {
        self.allow_right_click(false);
        return;
    }
    self.$vis.on('contextmenu', function (event) {
        event.preventDefault();
        if (!self.xRange || !self.yRange || !self.contour_plot) return;
        let svgNode = self.$vis.node();
        if (!svgNode) return;
        let [x, y] = (typeof d3 !== 'undefined' && d3.pointer)
            ? d3.pointer(event, svgNode)
            : [event.offsetX, event.offsetY];

        if (x < self.MARGINS.left || x > self.WIDTH - self.MARGINS.right ||
            y < self.MARGINS.top || y > self.HEIGHT - self.MARGINS.bottom) {
            return;
        }

        let targetX = self.xRange.invert(x);
        let targetY = self.yRange.invert(y);
        if (!Number.isFinite(targetX) || !Number.isFinite(targetY)) return;

        self.xscales.push(self.xscale.slice());
        self.yscales.push(self.yscale.slice());

        let spanX = self.xscale[1] - self.xscale[0];
        let spanY = self.yscale[1] - self.yscale[0];
        self.xscale = [targetX - spanX / 2, targetX + spanX / 2];
        self.yscale = [targetY - spanY / 2, targetY + spanY / 2];

        self.xRange.domain(self.xscale);
        self.yRange.domain(self.yscale);

        self.contour_plot.setCamera_ppm(self.xscale[0], self.xscale[1], self.yscale[0], self.yscale[1]);
        self.contour_plot.drawScene();
        self.reset_axis();
        if (self.x_cross_section_plot) self.x_cross_section_plot.zoom_x(self.xscale);
        if (self.y_cross_section_plot) self.y_cross_section_plot.zoom_y(self.yscale);
        if (typeof self.send_scales_to_other_window === 'function') self.send_scales_to_other_window();
        self.sync_3d_views(true);
    });
};


/**
 * Redraw peaks on the plot.
 * Only update peak color, size, thickness, and visibility
 * Will not change the peak position
 */
plotit.prototype.redraw_peaks = function () {
    let self = this;
    const vis = self.$vis || self.vis;
    const solidColor = d => has_peak_assignment(d) ? self.assigned_peak_color : self.peak_color;
    vis.selectAll('.peak')
        .attr('r', self.peak_size)
        .attr('stroke', function (d) {
            if (self.peak_color_flag === "SOLID") {
                return solidColor(d);
            }
            else {
                if (d[self.peak_color_flag] >= self.peak_color_flag_limit[0] && d[self.peak_color_flag] <= self.peak_color_flag_limit[1]) {
                    let scaled_value = (d[self.peak_color_flag] - self.peak_color_flag_limit[0]) / (self.peak_color_flag_limit[1] - self.peak_color_flag_limit[0]);
                    return self.peak_color_scale(scaled_value);
                }
                else if (d[self.peak_color_flag] < self.peak_color_flag_limit[0]) {
                    return self.peak_color_scale(0);
                }
                else // d[self.peak_color_flag] > self.peak_color_flag_limit[1]
                {
                    return self.peak_color_scale(1);
                }

            }

        })
        .attr('visibility', function (d) {
            if (typeof d.HEIGHT === "undefined" || d.HEIGHT > self.peak_level || d.HEIGHT < self.peak_level_negative) {
                return "visible";
            }
            else {
                return "hidden";
            }
        })
        .attr('fill', d => self.filled_peaks ? solidColor(d) : 'none')
        .attr('stroke-width', self.peak_thickness);
}

/**
 * Allow peak dragging
 */
plotit.prototype.allow_peak_dragging = function (flag) {

    let self = this;

    this.peak_drag = d3.drag()
        .on('start', function (d) {
            d3.select(this).raise().classed('active', true);

        })
        .on('drag', function (event, d) {
            d3.select(this)
                .attr('cx', event.x)
                .attr('cy', event.y);
        })
        .on('end', function (event, d) {
            /**
             * Get new coordinates of the peak
             */
            d.X_PPM = self.xRange.invert(event.x);
            d.Y_PPM = self.yRange.invert(event.y);
            /**
             * Check amplitude of the spectrum at the peak position
             * if less than lowest contour level, remove the peak
             */
            let y_pos = Math.floor((d.Y_PPM - self.spectrum.y_ppm_ref - self.spectrum.y_ppm_start) / self.spectrum.y_ppm_step);
            let x_pos = Math.floor((d.X_PPM - self.spectrum.x_ppm_ref - self.spectrum.x_ppm_start) / self.spectrum.x_ppm_step);
            let data_height = 0.0; //default value if out of range
            if (x_pos >= 0 && x_pos < self.spectrum.n_direct && y_pos >= 0 && y_pos < self.spectrum.n_indirect) {
                data_height = self.spectrum.raw_data[y_pos * self.spectrum.n_direct + x_pos];
            }

            /**
             * Update the peak in the picked peaks
             */
            if (self.peak_flag === 'picked') {
                self.spectrum.picked_peaks_object.update_row(d.INDEX, d.X_PPM, d.Y_PPM);
            }


        });

    if (flag === true && self.peak_flag === 'picked') {
        self.$vis.selectAll('.peak').call(self.peak_drag);
    }
    else {
        self.$vis.selectAll('.peak').on('.drag', null);
    }
}

/**
 * Allow click to add peaks
 */
plotit.prototype.allow_click_to_add_peak = function (flag) {

    let self = this;

    if (flag === true && self.peak_flag === 'picked') {
        self.$vis.on('click', function (event) {
            let coordinates = d3.pointer(event);
            let x_ppm = self.xRange.invert(coordinates[0]);
            let y_ppm = self.yRange.invert(coordinates[1]);
            /**
                 * Get amplitude of the spectrum at the peak position
                 */
            let y_pos = Math.floor((y_ppm - self.spectrum.y_ppm_ref - self.spectrum.y_ppm_start) / self.spectrum.y_ppm_step);
            let x_pos = Math.floor((x_ppm - self.spectrum.x_ppm_ref - self.spectrum.x_ppm_start) / self.spectrum.x_ppm_step);
            let data_height = 0.0; //default value if out of range
            if (x_pos >= 0 && x_pos < self.spectrum.n_direct && y_pos >= 0 && y_pos < self.spectrum.n_indirect) {
                data_height = self.spectrum.raw_data[y_pos * self.spectrum.n_direct + x_pos];
            }
            let new_peak = {
                X_PPM: x_ppm,
                Y_PPM: y_ppm,
                HEIGHT: data_height,
            };
            if (self.spectrum != null && (new_peak.HEIGHT > self.peak_level || new_peak.HEIGHT < self.peak_level_negative)) {
                self.spectrum.picked_peaks_object.add_row(new_peak);
                self.draw_peaks();
            }
        });
    }
    else {
        self.$vis.on('click', null);
    }
};

/**
 * Remove peaks from the plot
 */
plotit.prototype.remove_picked_peaks = function () {
    let self = this;
    self.spectrum = null;
    self.$vis.selectAll('.peak').remove();
    self.$vis.selectAll('.peak_text').remove();
    self.remove_selected_peak_cross();
};

/**
 * Get current visible region
 */
plotit.prototype.get_visible_region = function () {
    return [this.xscale[1], this.xscale[0], this.yscale[1], this.yscale[0]];
}


/**
 * Modify predicted peaks (from spin simulation) to the plot
 * @param {Array} peaks: array of peaks, each peak object has the following properties:
 * [0]: ppm coordinate in x-axis
 * [1]: profile 
 * degeneracy: degeneracy of the peak (1,2,3,4,5. etc from spin simulation)
 * @param {Number} index: index of the predicted peaks to be modified in the array
 */
plotit.prototype.add_predicted_peaks = function (peaks, flag_valid, index) {
    let self = this;

    if (index >= self.predicted_peaks.length) {
        /**
         * Add empty array to self.predicted_peaks to reach length of index+1
         */
        for (let i = self.predicted_peaks.length; i <= index; i++) {
            self.predicted_peaks.push([]);
        }
    }
    self.predicted_peaks[index] = peaks;

    self.x = d3.scaleLinear().range([self.MARGINS.left, self.WIDTH - self.MARGINS.right])
        .domain(self.xscale);
    self.y = d3.scaleLinear().range([self.HEIGHT - self.MARGINS.bottom, self.MARGINS.top])
        .domain(self.yscale);

    self.$vis.selectAll('.predicted_peak_' + index).remove();

    self.line = d3.line()
        .x((d) => self.x(d[0]))
        .y((d) => self.y(d[1]));

    self.$vis.append('path')
        .attr('class', 'predicted_peak_' + index)
        .attr("d", self.line(peaks))
        .attr('fill', 'none')
        .attr('stroke', (flag_valid === true) ? 'green' : 'purple')
        .attr('stroke-width', 3);
}

/**
 * Handles label click.
 *
 * @param {any} event - Event
 * @param {any} target - Target
 * @param {any} isRotated - Is rotated
 */
plotit.prototype.handleLabelClick = function (event, target, isRotated) {
    const self = this;
    // Prevent event bubbling so dragging doesn't start immediately or cause issues
    if (event && event.stopPropagation) event.stopPropagation();

    const textNode = d3.select(target);
    // If already editing, ignore
    if (textNode.style("display") === "none") return;

    const currentText = textNode.text();
    const fontSize = parseFloat(textNode.attr("font-size"));

    // Hide the text node
    textNode.style("display", "none");

    // Append foreign object to the PARENT group
    const parentGroup = d3.select(target.parentNode);

    // Calculate appropriate dimensions for input
    // Approximate width based on characters
    const inputWidth = (currentText.length + 10) * (fontSize * 0.6);
    const inputHeight = fontSize + 10;

    const foreignObject = parentGroup.append("foreignObject")
        .attr("width", inputWidth)
        .attr("height", inputHeight)
        // Center the input relative to the group origin (0,0) since text-anchor is middle
        .attr("x", -inputWidth / 2)
        .attr("y", -fontSize) // approximate vertical alignment
        .style("overflow", "visible");

    const input = foreignObject.append("xhtml:input")
        .attr("type", "text")
        .attr("value", currentText)
        .style("font-size", fontSize + "px")
        .style("width", "100%")
        .style("height", "100%")
        .style("border", "1px dashed #333")
        .style("background", "rgba(255,255,255,0.8)")
        .style("text-align", "center")
        .style("color", "black");

    // Focus and select all text
    const inputNode = input.node();
    inputNode.focus();
    inputNode.select();

    let isClosed = false;

    const saveAndClose = () => {
        if (isClosed) return;
        isClosed = true;
        const newText = inputNode.value;
        textNode.text(newText);
        if (isRotated) {
            self.ylabel_text = newText;
        } else {
            self.xlabel_text = newText;
        }
        textNode.style("display", null);
        foreignObject.remove();
    };

    const cancelAndClose = () => {
        if (isClosed) return;
        isClosed = true;
        textNode.style("display", null);
        foreignObject.remove();
    }

    input.on("mousedown", function (event) {
        let e = event || d3.event;
        e.stopPropagation();
    });

    input.on("keydown", function (event) {
        let e = event || d3.event;
        if (e.keyCode === 13) { // Enter
            saveAndClose();
        }
        if (e.keyCode === 27) { // Escape
            cancelAndClose();
        }
    });

    input.on("blur", function () {
        saveAndClose();
    });
};

/**
 * Setups axis pan.
 */
plotit.prototype.setup_axis_pan = function () {
    let self = this;
    let mode = ""; // "x", "y", or ""
    let start_domain_x = [];
    let start_domain_y = [];
    let start_mouse = [];

    // Temporary scales for calculating delta
    let start_scale_x = null;
    let start_scale_y = null;

    let drag = d3.drag()
        .on("start", function (event) {
            // Check location. event.x, event.y are relative to the container ($vis)
            let x = event.x;
            let y = event.y;

            // Define detection zones (Margins)
            // Bottom-Left Corner: both X and Y
            // Left Margin: x < MARGINS.left
            // Bottom Margin: y > HEIGHT - MARGINS.bottom
            if (y > self.HEIGHT - self.MARGINS.bottom && x < self.MARGINS.left) {
                mode = "both";
                start_scale_x = d3.scaleLinear().domain(self.xscale).range([self.MARGINS.left, self.WIDTH - self.MARGINS.right]);
                start_scale_y = d3.scaleLinear().domain(self.yscale).range([self.HEIGHT - self.MARGINS.bottom, self.MARGINS.top]);
            } else if (y > self.HEIGHT - self.MARGINS.bottom) {
                mode = "x";
                start_scale_x = d3.scaleLinear().domain(self.xscale).range([self.MARGINS.left, self.WIDTH - self.MARGINS.right]);
            } else if (x < self.MARGINS.left) {
                mode = "y";
                // Y Scale is inverted pixel-wise: Range [Bottom, Top]
                start_scale_y = d3.scaleLinear().domain(self.yscale).range([self.HEIGHT - self.MARGINS.bottom, self.MARGINS.top]);
            } else {
                mode = "";
                return; // Do not consume if not in axis area
            }

            start_domain_x = self.xscale.slice();
            start_domain_y = self.yscale.slice();
            start_mouse = [x, y];
        })
        .on("drag", function (event) {
            if (mode === "") return;

            let x = event.x;
            let y = event.y;

            if (mode === "x" || mode === "both") {
                // Calculate PPM shift using the initial scale
                let start_ppm = start_scale_x.invert(start_mouse[0]);
                let curr_ppm = start_scale_x.invert(x);
                let delta_ppm = start_ppm - curr_ppm;

                self.xscale = [start_domain_x[0] + delta_ppm, start_domain_x[1] + delta_ppm];
                self.xRange.domain(self.xscale);
            }
            if (mode === "y" || mode === "both") {
                let start_ppm = start_scale_y.invert(start_mouse[1]);
                let curr_ppm = start_scale_y.invert(y);
                let delta_ppm = start_ppm - curr_ppm;

                self.yscale = [start_domain_y[0] + delta_ppm, start_domain_y[1] + delta_ppm];
                self.yRange.domain(self.yscale);
            }

            // Update View
            self.contour_plot.setCamera_ppm(self.xscale[0], self.xscale[1], self.yscale[0], self.yscale[1]);
            self.contour_plot.drawScene();
            self.reset_axis();
            if (mode === "x" || mode === "both") {
                if (self.x_cross_section_plot) self.x_cross_section_plot.zoom_x(self.xscale);
            }
            if (mode === "y" || mode === "both") {
                if (self.y_cross_section_plot) self.y_cross_section_plot.zoom_y(self.yscale);
            }
            self.sync_3d_views(false);
        })
        .on("end", function (event) {
            if (mode !== "") {
                self.xscales.push(start_domain_x);
                self.yscales.push(start_domain_y);
                self.send_scales_to_other_window();
                mode = "";
                self.reset_axis();
                self.sync_3d_views(true);
            }
        });

    const ensureEventView = function (e) {
        if (e && !e.view && typeof window !== "undefined") {
            try {
                Object.defineProperty(e, "view", { value: window, configurable: true });
            } catch (_) {
                e.view = window;
            }
        }
    };
    if (this.$vis && typeof this.$vis.node === "function" && this.$vis.node()) {
        this.$vis.node().addEventListener("mousedown", ensureEventView, true);
    }
    if (typeof window !== "undefined" && !window.__plotit_ensure_event_view) {
        window.__plotit_ensure_event_view = true;
        window.addEventListener("mousemove", ensureEventView, true);
        window.addEventListener("mouseup", ensureEventView, true);
    }

    this.$vis.call(drag);
};


/**
 * Setups axis wheel.
 */
plotit.prototype.setup_axis_wheel = function () {
    let self = this;

    // Attach native wheel event to the SVG element node
    // d3 selection .on("wheel", ...) might be easier but let's use node() to be sure about options like passive: false
    let svgNode = this.$vis.node();

    svgNode.addEventListener("wheel", function (event) {

        // Check location
        let [x, y] = (typeof d3 !== 'undefined' && d3.pointer) ? d3.pointer(event, svgNode) : [event.offsetX, event.offsetY];

        let isX = (y > self.HEIGHT - self.MARGINS.bottom);
        let isY = (x < self.MARGINS.left);

        if (!isX && !isY) {
            return; // Not in axis region
        }

        event.preventDefault(); // Prevent page scroll

        // Zoom Factor
        let k = event.deltaY > 0 ? 1.1 : 0.9;

        // Perform Zoom

        // Determine Pivot Point (Cursor vs Center)
        let pivot_x_pixel = x;
        let pivot_y_pixel = y;

        // If Double Zoom (Corner), use Viewer Center as Pivot
        if (isX && isY) {
            pivot_x_pixel = self.MARGINS.left + (self.WIDTH - self.MARGINS.left - self.MARGINS.right) / 2.0;
            pivot_y_pixel = self.MARGINS.top + (self.HEIGHT - self.MARGINS.top - self.MARGINS.bottom) / 2.0;
        }

        if (isX) {
            // Center zoom around Pivot PPM
            let pivot_ppm = self.xRange.invert(pivot_x_pixel);
            let current_domain = self.xscale;
            let span = current_domain[1] - current_domain[0];
            let new_span = span * k;

            // Maintain relative position of pivot_ppm 
            // PPM = Start + (Span * Ratio)
            // Ratio = (PPM - Start) / Span
            let ratio = (pivot_ppm - current_domain[0]) / span;

            let new_start = pivot_ppm - (new_span * ratio);
            let new_end = new_start + new_span;

            self.xscale = [new_start, new_end];
        }

        if (isY) {
            let pivot_ppm = self.yRange.invert(pivot_y_pixel);
            let current_domain = self.yscale;
            let span = current_domain[1] - current_domain[0];
            let new_span = span * k;
            let ratio = (pivot_ppm - current_domain[0]) / span;

            let new_start = pivot_ppm - (new_span * ratio);
            let new_end = new_start + new_span;

            self.yscale = [new_start, new_end];
        }

        // Apply Updates
        self.xRange.domain(self.xscale);
        self.yRange.domain(self.yscale);

        self.contour_plot.setCamera_ppm(self.xscale[0], self.xscale[1], self.yscale[0], self.yscale[1]);
        self.contour_plot.drawScene();
        self.reset_axis();
        if (self.x_cross_section_plot) self.x_cross_section_plot.zoom_x(self.xscale);
        if (self.y_cross_section_plot) self.y_cross_section_plot.zoom_y(self.yscale);
        self.send_scales_to_other_window();
        self.sync_3d_views();

    }, { passive: false });
};


/**
 * Pan the view to center on a specific PPM value for a given axis
 * @param {string} axis - "x" or "y"
 * @param {number} center_ppm - The new center PPM
 */
plotit.prototype.pan_to_center_ppm = function (axis, center_ppm) {
    let self = this;
    if (axis === "x") {
        let span = self.xscale[1] - self.xscale[0];
        let half_span = span / 2;
        self.xscale = [center_ppm - half_span, center_ppm + half_span];
        self.xRange.domain(self.xscale);
    } else if (axis === "y") {
        let span = self.yscale[1] - self.yscale[0];
        let half_span = span / 2;
        self.yscale = [center_ppm - half_span, center_ppm + half_span];
        self.yRange.domain(self.yscale);
    }

    self.contour_plot.setCamera_ppm(self.xscale[0], self.xscale[1], self.yscale[0], self.yscale[1]);
    self.contour_plot.drawScene();
    self.reset_axis();

    // We do NOT call sync_3d_views() recursively if this was called FROM a sync event
    // But here we assume this is called from a slider or internal logic.
    self.sync_3d_views();
};

/**
 * Sets a secondary (parallel) X axis on the top edge of the plot.
 * @param {Object} config - Configuration object containing label, primary_range, secondary_range, unit
 */
plotit.prototype.set_secondary_x_axis = function (config) {
    this.secondary_x_config = config;
    this.update_secondary_x_axis();
};

/**
 * Updates the secondary X axis scale, ticks, and label based on current primary X scale.
 */
plotit.prototype.update_secondary_x_axis = function () {
    if (!this.secondary_x_config || !this.$vis) return;
    const cfg = this.secondary_x_config;
    const self = this;

    const prim_start = cfg.primary_range[0];
    const prim_end = cfg.primary_range[1];
    const sec_start = cfg.secondary_range[0];
    const sec_end = cfg.secondary_range[1];

    const mapVal = function (val) {
        const denom = prim_end - prim_start;
        if (Math.abs(denom) < 1e-9) return sec_start;
        const t = (val - prim_start) / denom;
        return sec_start + t * (sec_end - sec_start);
    };

    if (!this.xRange2) {
        this.xRange2 = d3.scaleLinear();
    }
    this.xRange2.range([this.MARGINS.left, this.WIDTH - this.MARGINS.right]);
    const sec_dom0 = mapVal(this.xscale[0]);
    const sec_dom1 = mapVal(this.xscale[1]);
    this.xRange2.domain([sec_dom0, sec_dom1]);

    let thickness = Math.round(self.fontsize * 0.05);
    if (thickness < 1) thickness = 1;

    const estimatedTickWidth = self.fontsize * 4;
    const maxTicks = Math.floor((this.WIDTH - this.MARGINS.left - this.MARGINS.right) / estimatedTickWidth);
    this.xAxis2 = d3.axisTop(this.xRange2).ticks(maxTicks).tickSizeInner(6 * thickness);

    if (!this.$xAxis2_svg) {
        this.$xAxis2_svg = this.$vis.append('svg:g')
            .attr('class', 'xaxis2');
    }
    this.$xAxis2_svg.attr('transform', 'translate(0,' + this.MARGINS.top + ')');

    this.$xAxis2_svg.call(this.xAxis2);

    this.$xAxis2_svg.select(".domain").style("stroke-width", thickness + "px");
    this.$xAxis2_svg.selectAll(".tick line").style("stroke-width", thickness + "px");

    this.$vis.selectAll(".xaxis2>.tick>text")
        .each(function () {
            d3.select(this)
                .style("font-size", self.fontsize + "px")
                .style("font-family", "Arial, Helvetica, sans-serif")
                .style("fill", "#0f172a");
        });
    this.$vis.selectAll(".xaxis2 path, .xaxis2 line")
        .style("stroke", "#475569");

    // Secondary X label centered above axis
    const xLabel2X = this.MARGINS.left + (this.WIDTH - this.MARGINS.left - this.MARGINS.right) / 2;
    const xLabel2Y = this.MARGINS.top > 60
        ? Math.max(16, this.MARGINS.top / 2 - this.fontsize / 2 + 5)
        : Math.max(12, this.MARGINS.top - 20);

    if (!this.$xLabel2Group) {
        this.$xLabel2Group = this.$vis.append("g")
            .attr("class", "x2-label-group");
        this.$xLabel2Group.append("text")
            .attr("class", "xlabel2")
            .attr("text-anchor", "middle")
            .attr("font-family", "Arial, Helvetica, sans-serif")
            .attr("font-weight", "bold")
            .attr("fill", "#1e3a8a");
    }
    this.$xLabel2Group.attr("transform", `translate(${xLabel2X}, ${xLabel2Y})`);
    this.$xLabel2Group.select(".xlabel2")
        .attr("font-size", (this.fontsize + 1) + "px")
        .text(cfg.label || "");
};

/**
 * Removes the secondary X axis from the plot.
 */
plotit.prototype.remove_secondary_x_axis = function () {
    this.secondary_x_config = null;
    if (this.$xAxis2_svg) {
        this.$xAxis2_svg.remove();
        this.$xAxis2_svg = null;
    }
    if (this.$xLabel2Group) {
        this.$xLabel2Group.remove();
        this.$xLabel2Group = null;
    }
    this.xRange2 = null;
    this.xAxis2 = null;
};

/**
 * Sets a secondary (parallel) Y axis on the right edge of the plot.
 * @param {Object} config - Configuration object containing label, primary_range, secondary_range, unit
 */
plotit.prototype.set_secondary_y_axis = function (config) {
    this.secondary_y_config = config;
    this.update_secondary_y_axis();
};

/**
 * Updates the secondary Y axis scale, ticks, and label based on current primary Y scale.
 */
plotit.prototype.update_secondary_y_axis = function () {
    if (!this.secondary_y_config || !this.$vis) return;
    const cfg = this.secondary_y_config;
    const self = this;

    const prim_start = cfg.primary_range[0];
    const prim_end = cfg.primary_range[1];
    const sec_start = cfg.secondary_range[0];
    const sec_end = cfg.secondary_range[1];

    const mapVal = function (val) {
        const denom = prim_end - prim_start;
        if (Math.abs(denom) < 1e-9) return sec_start;
        const t = (val - prim_start) / denom;
        return sec_start + t * (sec_end - sec_start);
    };

    if (!this.yRange2) {
        this.yRange2 = d3.scaleLinear();
    }
    this.yRange2.range([this.HEIGHT - this.MARGINS.bottom, this.MARGINS.top]);
    const sec_dom0 = mapVal(this.yscale[0]);
    const sec_dom1 = mapVal(this.yscale[1]);
    this.yRange2.domain([sec_dom0, sec_dom1]);

    let thickness = Math.round(self.fontsize * 0.05);
    if (thickness < 1) thickness = 1;

    const estimatedTickHeight = self.fontsize * 2;
    const maxTicksY = Math.floor((this.HEIGHT - this.MARGINS.top - this.MARGINS.bottom) / estimatedTickHeight);
    this.yAxis2 = d3.axisRight(this.yRange2).ticks(maxTicksY).tickSizeInner(6 * thickness);

    if (!this.$yAxis2_svg) {
        this.$yAxis2_svg = this.$vis.append('svg:g')
            .attr('class', 'yaxis2');
    }
    this.$yAxis2_svg.attr('transform', 'translate(' + (this.WIDTH - this.MARGINS.right) + ',0)');

    this.$yAxis2_svg.call(this.yAxis2);

    this.$yAxis2_svg.select(".domain").style("stroke-width", thickness + "px");
    this.$yAxis2_svg.selectAll(".tick line").style("stroke-width", thickness + "px");

    this.$vis.selectAll(".yaxis2>.tick>text")
        .each(function () {
            d3.select(this)
                .style("font-size", self.fontsize + "px")
                .style("font-family", "Arial, Helvetica, sans-serif")
                .style("fill", "#0f172a");
        });
    this.$vis.selectAll(".yaxis2 path, .yaxis2 line")
        .style("stroke", "#475569");

    // Secondary Y label placed on the right
    const yLabel2X = this.MARGINS.right > 80
        ? (this.WIDTH - (this.MARGINS.right / 2 - this.fontsize / 2 - 15))
        : (this.WIDTH - this.MARGINS.right + 42);
    const yLabel2Y = this.MARGINS.top + (this.HEIGHT - this.MARGINS.top - this.MARGINS.bottom) / 2;

    if (!this.$yLabel2Group) {
        this.$yLabel2Group = this.$vis.append("g")
            .attr("class", "y2-label-group");
        this.$yLabel2Group.append("text")
            .attr("class", "ylabel2")
            .attr("text-anchor", "middle")
            .attr("font-family", "Arial, Helvetica, sans-serif")
            .attr("font-weight", "bold")
            .attr("fill", "#1e3a8a");
    }
    this.$yLabel2Group.attr("transform", `translate(${yLabel2X}, ${yLabel2Y}) rotate(90)`);
    this.$yLabel2Group.select(".ylabel2")
        .attr("font-size", (this.fontsize + 1) + "px")
        .text(cfg.label || "");
};

/**
 * Removes the secondary Y axis from the plot.
 */
plotit.prototype.remove_secondary_y_axis = function () {
    this.secondary_y_config = null;
    if (this.$yAxis2_svg) {
        this.$yAxis2_svg.remove();
        this.$yAxis2_svg = null;
    }
    if (this.$yLabel2Group) {
        this.$yLabel2Group.remove();
        this.$yLabel2Group = null;
    }
    this.yRange2 = null;
    this.yAxis2 = null;
};

/* =========================================================================
 * SPIN Webserver / Metabolomics Query & Reference Methods
 * ========================================================================= */

plotit.prototype.update_contour_ref = function (ref1, ref2) {
    if (this.spectrum) {
        this.spectrum.x_ppm_ref = (this.spectrum.x_ppm_ref || 0) + ref1;
        this.spectrum.y_ppm_ref = (this.spectrum.y_ppm_ref || 0) + ref2;
    }
    if (Array.isArray(this.init_xscale) && this.init_xscale.length === 2 && !isNaN(this.init_xscale[0])) {
        this.init_xscale = [this.init_xscale[0] + ref1, this.init_xscale[1] + ref1];
    }
    if (Array.isArray(this.init_yscale) && this.init_yscale.length === 2 && !isNaN(this.init_yscale[0])) {
        this.init_yscale = [this.init_yscale[0] + ref2, this.init_yscale[1] + ref2];
    }

    if (this.spectral_information) {
        const sInfo = Array.isArray(this.spectral_information) ? this.spectral_information : [this.spectral_information];
        const cInfo = this.contour_plot && this.contour_plot.spectral_information
            ? (Array.isArray(this.contour_plot.spectral_information) ? this.contour_plot.spectral_information : [this.contour_plot.spectral_information])
            : [];
        for (let i = 0; i < sInfo.length; i++) {
            if (sInfo[i] && !cInfo.includes(sInfo[i])) {
                sInfo[i].x_ppm_ref = (sInfo[i].x_ppm_ref || 0) + ref1;
                sInfo[i].y_ppm_ref = (sInfo[i].y_ppm_ref || 0) + ref2;
            }
        }
    }

    if (!this.contour_plot) {
        return;
    }
    this.contour_plot.update_ppm(ref1, ref2);
    if (this.contour_plot.clearCamera) this.contour_plot.clearCamera();
    this.contour_plot.setCamera_ppm(this.xscale[0], this.xscale[1], this.yscale[0], this.yscale[1]);
    this.contour_plot.drawScene();
};

plotit.prototype.set_recon_visible = function (visible) {
    this.show_recon = !!visible;
    if (!this.contour_plot || !this.spectral_type) return;
    for (var i = 0; i < this.spectral_type.length; i++) {
        if (this.spectral_type[i] === "hsqcrecon") {
            if (this.contour_plot.visible) {
                this.contour_plot.visible[i] = this.show_recon ? 1 : 0;
            }
        }
    }
    this.contour_plot.drawScene();
};

plotit.prototype.toggle_recon = function () {
    if (!this.contour_plot || !this.spectral_type) return;
    var current = (this.show_recon !== undefined) ? this.show_recon : true;
    this.set_recon_visible(!current);
};

// Text representation of peaks (using integral if present, otherwise index)
plotit.prototype.text = function () {
    if (!this.realdata) return;
    var out = "";
    var temp = this.realdata.slice(0);
    temp.sort(function (a, b) { return a.cs_x - b.cs_x; });

    for (var i = 0; i < temp.length; i++) {
        if (typeof temp[i].noise !== "undefined" && temp[i].noise === 0) {
            continue;
        }
        if (typeof temp[i].intergral !== "undefined") {
            out += temp[i].cs_x.toFixed(3) + " " + temp[i].cs_y.toFixed(2) + " " + temp[i].index.toFixed(2) + " " + temp[i].intergral.toFixed(2) + "\n";
        } else {
            out += temp[i].cs_x.toFixed(3) + " " + temp[i].cs_y.toFixed(2) + " " + temp[i].index.toFixed(2) + " " + temp[i].index.toFixed(2) + "\n";
        }
    }

    if (this.drawto_peak) {
        $(this.drawto_peak).val(out);
    }
};

plotit.prototype.transition_data = function () {
    var self = this;
    if (this.preparedata) this.preparedata();
    if (typeof this.dss !== "undefined" && this.prepare_dss) this.prepare_dss();

    let vis = this.$vis || this.vis;
    if (vis) {
        vis.selectAll(".point")
            .attr("cx", function (d) { return d.x; })
            .attr("cy", function (d) { return d.y; });

        vis.selectAll(".point_match")
            .attr("cx", function (d) { return self.xRange(d.x); })
            .attr("cy", function (d) { return self.yRange(d.y); });

        vis.selectAll(".dss")
            .attr("cx", function (d) { return d.x; })
            .attr("cy", function (d) { return d.y; });

        vis.selectAll(".dss2")
            .attr("cx", function (d) { return d.x; })
            .attr("cy", function (d) { return d.y; });

        vis.selectAll(".line")
            .attr('d', function (d) { return self.lineFunc(d); });

        vis.selectAll(".compound2")
            .attr("transform", function (d) { return "translate(" + self.xRange(d.x) + "," + self.yRange(d.y) + ")"; });
    }
};

plotit.prototype.brushend_zoom = function (selection) {
    var self = this;
    if (Math.abs(selection[0][0] - selection[1][0]) < 3.0 || Math.abs(selection[0][1] - selection[1][1]) < 3.0) {
        return;
    }
    if (Array.isArray(this.xscale) && Array.isArray(this.yscale)) {
        this.xscales.push([this.xscale[0], this.xscale[1]]);
        this.yscales.push([this.yscale[0], this.yscale[1]]);
    }
    this.xscale = [self.xRange.invert(selection[0][0]), self.xRange.invert(selection[1][0])];
    this.yscale = [self.yRange.invert(selection[1][1]), self.yRange.invert(selection[0][1])];
    this.xRange.domain(this.xscale);
    this.yRange.domain(this.yscale);

    if (!this.init_xscale || isNaN(this.init_xscale[0])) {
        let sInfo = Array.isArray(this.spectral_information) ? this.spectral_information[0] : this.spectral_information;
        if (sInfo && sInfo.x_ppm_start !== undefined && sInfo.x_ppm_step !== undefined && sInfo.n_direct) {
            let xRef = sInfo.x_ppm_ref || 0;
            let x0 = sInfo.x_ppm_start + xRef;
            this.init_xscale = [x0, x0 + sInfo.x_ppm_step * sInfo.n_direct];
        }
    }
    if (!this.init_yscale || isNaN(this.init_yscale[0])) {
        let sInfo = Array.isArray(this.spectral_information) ? this.spectral_information[0] : this.spectral_information;
        if (sInfo && sInfo.y_ppm_start !== undefined && sInfo.y_ppm_step !== undefined && sInfo.n_indirect) {
            let yRef = sInfo.y_ppm_ref || 0;
            let y0 = sInfo.y_ppm_start + yRef;
            this.init_yscale = [y0, y0 + sInfo.y_ppm_step * sInfo.n_indirect];
        }
    }

    if (this.contour_plot) {
        if (this.contour_plot.clearCamera) this.contour_plot.clearCamera();
        this.contour_plot.setCamera_ppm(this.xscale[0], this.xscale[1], this.yscale[0], this.yscale[1]);
        this.contour_plot.drawScene();
    }

    this.transition_data();
    this.reset_axis();
    if (this.x_cross_section_plot) this.x_cross_section_plot.zoom_x(this.xscale);
    if (this.y_cross_section_plot) this.y_cross_section_plot.zoom_y(this.yscale);
    this.send_scales_to_other_window();
    this.sync_3d_views();
    this.brushend_time = new Date().getTime() + 100;
};

plotit.prototype.brushend_remove = function (selection) {
    if (this.stage >= 2) return;
    var self = this;
    var ppm_x1 = self.xRange.invert(selection[0][0]);
    var ppm_x2 = self.xRange.invert(selection[1][0]);
    var ppm_y1 = self.yRange.invert(selection[0][1]);
    var ppm_y2 = self.yRange.invert(selection[1][1]);

    if (ppm_x1 > ppm_x2) { var t = ppm_x1; ppm_x1 = ppm_x2; ppm_x2 = t; }
    if (ppm_y1 > ppm_y2) { var t = ppm_y1; ppm_y1 = ppm_y2; ppm_y2 = t; }

    if (self.PointData) {
        for (var i = self.PointData.length - 1; i >= 0; i--) {
            if (self.PointData[i].cs_x >= ppm_x1 && self.PointData[i].cs_x <= ppm_x2 &&
                self.PointData[i].cs_y >= ppm_y1 && self.PointData[i].cs_y <= ppm_y2) {
                self.PointData.splice(i, 1);
            }
        }
    }

    self.realdata = [];
    if (self.PointData) {
        for (var i = 0; i < self.PointData.length; i++) {
            if (self.is_peak_visible(self.PointData[i])) self.realdata.push(self.PointData[i]);
        }
    }

    self.preparedata();
    self.update_picked_peaks();
    self.brushend_time = new Date().getTime() + 100;
    self.text();
};

plotit.prototype.preparedata = function () {
    if (!this.realdata) return;
    for (var j = 0; j < this.realdata.length; j++) {
        let px = typeof this.realdata[j].cs_x !== "undefined" ? this.realdata[j].cs_x : (typeof this.realdata[j].X_PPM !== "undefined" ? this.realdata[j].X_PPM : this.realdata[j].x_ppm);
        let py = typeof this.realdata[j].cs_y !== "undefined" ? this.realdata[j].cs_y : (typeof this.realdata[j].Y_PPM !== "undefined" ? this.realdata[j].Y_PPM : this.realdata[j].y_ppm);
        if (typeof px !== "undefined") this.realdata[j].x = this.xRange(px);
        if (typeof py !== "undefined") this.realdata[j].y = this.yRange(py);
    }
};

plotit.prototype.invertdata = function () {
    if (!this.realdata) return;
    for (var j = 0; j < this.realdata.length; j++) {
        this.realdata[j].cs_x = this.xRange.invert(this.realdata[j].x);
        this.realdata[j].cs_y = this.yRange.invert(this.realdata[j].y);
    }
};

plotit.prototype.prepare_dss = function () {
    if (this.dss) {
        for (var j = 0; j < this.dss.length; j++) {
            this.dss[j].x = this.xRange(this.dss[j].cs_x);
            this.dss[j].y = this.yRange(this.dss[j].cs_y);
        }
    }
    if (this.dss2) {
        for (var j = 0; j < this.dss2.length; j++) {
            this.dss2[j].x = this.xRange(this.dss2[j].cs_x);
            this.dss2[j].y = this.yRange(this.dss2[j].cs_y);
        }
    }
};

plotit.prototype.toggle_peak = function (flag) {
    if (typeof flag === "undefined") {
        this.show_peak = 1 - this.show_peak;
    } else {
        this.show_peak = flag;
    }
    let vis = this.$vis || this.vis;
    if (vis) {
        vis.selectAll(".point").style("opacity", this.show_peak);
        vis.selectAll(".point_match").style("opacity", this.show_peak);
    }
};

plotit.prototype.removepeaks = function () {
    this.stage = 1;
    this.data1 = [];
    this.data2 = [];
    this.compounds = [];

    let vis = this.$vis || this.vis;
    if (vis) {
        vis.selectAll(".point_match").data([]).exit().remove();
        vis.selectAll(".compound").data([]).exit().remove();
        vis.selectAll(".compound2").data([]).exit().remove();
        vis.selectAll(".point").remove();
    }

    this.realdata = [];
    if (this.PointData) {
        for (var i = 0; i < this.PointData.length; i++) {
            if (this.is_peak_visible(this.PointData[i])) this.realdata.push(this.PointData[i]);
        }
    }

    if (vis) {
        let clipUrl = this.clipId ? ("url(#" + this.clipId + ")") : "url(#clip)";
        vis.selectAll(".point")
            .data(this.realdata)
            .enter().append("circle")
            .attr("class", "point")
            .attr("clip-path", clipUrl)
            .attr("r", 4.0)
            .attr("fill-opacity", 0.0)
            .style("opacity", this.show_peak)
            .attr("stroke", "blue")
            .attr("stroke-width", "1")
            .attr("cx", function (d) { return d.x; })
            .attr("cy", function (d) { return d.y; });
    }

    if (this.legend) {
        this.legend.selectAll(".legend").data([]).exit().remove();
    }
    if (this.drawto_legend) {
        $(this.drawto_legend).height(20);
    }
};

plotit.prototype.addpeaks = function (data1, compounds) {
    var self = this;
    this.stage = 2;
    this.data1 = data1;

    let vis = this.$vis || this.vis;
    if (vis) {
        let clipUrl = this.clipId ? ("url(#" + this.clipId + ")") : "url(#clip)";
        vis.selectAll(".point").data([]).exit().remove();
        vis.selectAll(".dss").data([]).exit().remove();
        vis.selectAll(".dss2").data([]).exit().remove();

        vis.selectAll(".point_match")
            .data(this.data1)
            .enter().append("circle")
            .attr("class", "point_match")
            .attr("clip-path", clipUrl)
            .attr("r", function (d) { return (d.z && d.z.length >= 1) ? 4.0 : 3.0; })
            .attr("fill-opacity", 0.0)
            .attr("stroke", "black")
            .attr("stroke-width", function (d) {
                if (d.z && d.z.length > 1) return 4;
                if (d.z && d.z.length === 1) return 2;
                return 1;
            })
            .attr("cx", function (d) { return self.xRange(d.x); })
            .attr("cy", function (d) { return self.yRange(d.y); });
    }

    this.update_compound(compounds);
    this.dolegend();
};

plotit.prototype.color_compound = function (m) {
    var data = ['#1f77b4', '#ff7f0e', '#2ca02c', '#d62728', '#9467bd', '#8c564b', '#e377c2', '#bcbd22', '#17becf'];
    return data[m % data.length];
};

plotit.prototype.update_compound = function (compounds) {
    var self = this;
    this.compounds = compounds || [];

    for (var i = 0; i < this.compounds.length; i++) {
        this.compounds[i].show = 1;
        if (this.compounds[i].peaks) {
            for (var j = 0; j < this.compounds[i].peaks.length; j++) {
                this.compounds[i].peaks[j].z = i;
            }
        }
    }

    this.color_compound2 = d3.scaleLinear().rangeRound([0, 8]).domain([0, Math.max(this.compounds.length, 8)]);

    let vis = this.$vis || this.vis;
    if (!vis) return;

    vis.selectAll(".compound").remove();

    let clipUrl = this.clipId ? ("url(#" + this.clipId + ")") : "url(#clip)";

    const index = d3.local();

    this.compound = vis.selectAll(".compound")
        .data(this.compounds)
        .enter().append("g")
        .attr("class", "compound")
        .attr("clip-path", clipUrl)
        .each(function (d, i) {
            index.set(this, i);
        })
        .style("opacity", function (d) { return (d.show === 1 || d.show === 1.0) ? 1.0 : 0.0; })
        .style("display", function (d) { return (d.show === 1 || d.show === 1.0) ? "inline" : "none"; })
        .attr('stroke', function (d, i) { return self.color_compound(self.color_compound2(i)); });

    var defaultShapes = [
        "M 0 -4 L 4 4 L -4 4 Z",              // triangle
        "M 0 -4 L 4 0 L 0 4 L -4 0 Z",        // diamond
        "M -4 -1 L -1 -1 L -1 -4 L 1 -4 L 1 -1 L 4 -1 L 4 1 L 1 1 L 1 4 L -1 4 L -1 1 L -4 1 Z", // cross
        "M -3 -3 L 3 -3 L 3 3 L -3 3 Z",      // square
        "M -4 0 A 4 4 0 1 0 4 0 A 4 4 0 1 0 -4 0" // circle
    ];
    var activeShapes = (Array.isArray(this.shapes) && this.shapes.length > 0) ? this.shapes : defaultShapes;

    this.compound2 = this.compound.selectAll(".compound2")
        .data(function (d) { return d.peaks || []; }).enter().append("path")
        .attr("class", "compound2")
        .attr('stroke-width', 2)
        .attr('fill', 'none')
        .attr("d", function (d, i) {
            let shapeIdx = (typeof d.z !== 'undefined' ? d.z : i) % activeShapes.length;
            return activeShapes[shapeIdx];
        })
        .attr("transform", function (d) { return "translate(" + self.xRange(d.x) + "," + self.yRange(d.y) + ")"; });
};

plotit.prototype.dolegend = function () {
    var self = this;
    if (!this.drawto_legend) return;
    this.legend = d3.select(this.drawto_legend);

    this.legend.selectAll(".legend").remove();
    this.legend.selectAll(".legend2").remove();

    let svg_id = this.drawto ? this.drawto.replace(/[^a-zA-Z0-9_-]/g, "") : "";
    let elem = svg_id ? document.getElementById(svg_id) : null;
    var t = elem ? elem.clientWidth : 1024;
    if (t < 1024) t = 1024;
    t = t - 15;

    var n_perline = Math.round(t / 200 - 0.5);
    if (n_perline < 1) n_perline = 1;

    const index = d3.local();
    var defaultShapes = [
        "M 0 -4 L 4 4 L -4 4 Z",
        "M 0 -4 L 4 0 L 0 4 L -4 0 Z",
        "M -4 -1 L -1 -1 L -1 -4 L 1 -4 L 1 -1 L 4 -1 L 4 1 L 1 1 L 1 4 L -1 4 L -1 1 L -4 1 Z",
        "M -3 -3 L 3 -3 L 3 3 L -3 3 Z",
        "M -4 0 A 4 4 0 1 0 4 0 A 4 4 0 1 0 -4 0"
    ];
    var activeShapes = (Array.isArray(this.shapes) && this.shapes.length > 0) ? this.shapes : defaultShapes;

    this.legend.selectAll(".legend").data(this.compounds || [])
        .enter().append("text").attr("class", "legend")
        .attr("x", function (d, i) { return 30 + (i % n_perline) * 200; })
        .attr("y", function (d, i) { return 40 + 20 * Math.round(i / n_perline - 0.5); })
        .style("fill", function (d, i) { return (d.show === 0 || d.show === 0.0) ? "gray" : self.color_compound(self.color_compound2(i)); })
        .each(function (d, i) { index.set(this, i); })
        .text(function (d) { return d.name ? d.name.substring(0, 18) : ""; })
        .on("click", function (event, d) {
            self.legendClick(index.get(this));
        });

    this.legend.selectAll(".legend2").data(this.compounds || [])
        .enter().append("path").attr("class", "legend2")
        .attr('stroke-width', 2)
        .attr('fill', 'none')
        .attr("d", function (d, i) { return activeShapes[i % activeShapes.length]; })
        .attr('stroke', function (d, i) { return (d.show === 0 || d.show === 0.0) ? "gray" : self.color_compound(self.color_compound2(i)); })
        .attr("transform", function (d, i) { return "translate(" + ((i % n_perline) * 200 + 10) + "," + (35 + 20 * Math.round(i / n_perline - 0.5)) + ")"; });

    var len = 60 + 20 * Math.round((this.compounds ? this.compounds.length : 0) / n_perline - 0.5);
    $(this.drawto_legend).height(len);
    $(this.drawto_legend).width(t);
};

plotit.prototype.legendall = function (show) {
    var obj = this;
    if (!this.compounds) return;

    for (var i = 0; i < this.compounds.length; i++) {
        this.compounds[i].show = show;
    }

    let vis = this.$vis || this.vis;
    if (vis) {
        vis.selectAll(".compound")
            .style("opacity", function (d) { return (d.show === 1 || d.show === 1.0) ? 1.0 : 0.0; })
            .style("display", function (d) { return (d.show === 1 || d.show === 1.0) ? "inline" : "none"; });
    }

    if (!this.legend && this.drawto_legend) {
        this.legend = d3.select(this.drawto_legend);
    }
    if (this.legend) {
        this.legend.selectAll(".legend").style("fill", function (d, i) {
            return (d.show === 1.0 || d.show === 1) ? obj.color_compound(obj.color_compound2(i)) : "gray";
        });
        this.legend.selectAll(".legend2").style("stroke", function (d, i) {
            return (d.show === 1.0 || d.show === 1) ? obj.color_compound(obj.color_compound2(i)) : "gray";
        });
    }
};

plotit.prototype.show_one = function (index) {
    var obj = this;
    let vis = this.$vis || this.vis;
    if (vis) {
        vis.selectAll(".compound")
            .style("opacity", function (d, i) {
                return (d.show === 1.0 || d.show === 1) ? 1.0 : 0.0;
            })
            .style("display", function (d, i) {
                return (d.show === 1.0 || d.show === 1) ? "inline" : "none";
            });
    }

    if (!this.legend && this.drawto_legend) {
        this.legend = d3.select(this.drawto_legend);
    }
    if (this.legend) {
        this.legend.selectAll(".legend").style("fill", function (d, i) {
            return (d.show === 1.0 || d.show === 1) ? obj.color_compound(obj.color_compound2(i)) : "gray";
        });
        this.legend.selectAll(".legend2").style("stroke", function (d, i) {
            return (d.show === 1.0 || d.show === 1) ? obj.color_compound(obj.color_compound2(i)) : "gray";
        });
    }
};

plotit.prototype.legendClick = function (index) {
    var obj = this;
    if (!this.compounds || !this.compounds[index]) return;
    this.compounds[index].show = 1 - (this.compounds[index].show || 0);

    let vis = this.$vis || this.vis;
    if (vis) {
        vis.selectAll(".compound")
            .style("opacity", function (d, i) {
                return (d.show === 1.0 || d.show === 1) ? 1.0 : 0.0;
            })
            .style("display", function (d, i) {
                return (d.show === 1.0 || d.show === 1) ? "inline" : "none";
            });
    }

    if (!this.legend && this.drawto_legend) {
        this.legend = d3.select(this.drawto_legend);
    }
    if (this.legend) {
        this.legend.selectAll(".legend").style("fill", function (d, i) {
            return (d.show === 1.0 || d.show === 1) ? obj.color_compound(obj.color_compound2(i)) : "gray";
        });
        this.legend.selectAll(".legend2").style("stroke", function (d, i) {
            return (d.show === 1.0 || d.show === 1) ? obj.color_compound(obj.color_compound2(i)) : "gray";
        });
    }
};

plotit.prototype.update_contour = function (value) {
    if (this.contour_plot && this.contour_plot.set_level_lb) {
        this.contour_plot.set_level_lb(value - 1);
    }
    if (this.contour_lbs && this.contour_lbs.length > 0) {
        this.contour_lbs[0] = value - 1;
    }
    if (this.levels && this.levels[value - 1]) {
        this.cutoff = this.levels[value - 1] * 0.99;
    }
    this.realdata = [];
    if (this.PointData) {
        for (var i = 0; i < this.PointData.length; i++) {
            if (this.is_peak_visible(this.PointData[i])) this.realdata.push(this.PointData[i]);
        }
    }
    this.preparedata();
    this.update_picked_peaks();
};

plotit.prototype.update_contour_negative = function (value) {
    if (this.contour_plot && this.contour_plot.contour_lbs_negative && this.contour_plot.contour_lbs_negative.length > 0) {
        this.contour_plot.contour_lbs_negative[0] = value - 1;
        if (this.contour_plot.drawScene) this.contour_plot.drawScene();
    }
    if (this.contour_lbs_negative && this.contour_lbs_negative.length > 0) {
        this.contour_lbs_negative[0] = value - 1;
    }
    if (this.negative_levels && this.negative_levels[value - 1]) {
        this.cutoff_negative = this.negative_levels[value - 1] * 0.99;
    }
    this.realdata = [];
    if (this.PointData) {
        for (var i = 0; i < this.PointData.length; i++) {
            if (this.is_peak_visible(this.PointData[i])) this.realdata.push(this.PointData[i]);
        }
    }
    this.preparedata();
    this.update_picked_peaks();
};

plotit.prototype.update_pointdata = function (input) {
    this.PointData = input || [];
    this.realdata = [];
    for (var i = 0; i < this.PointData.length; i++) {
        if (this.is_peak_visible(this.PointData[i])) this.realdata.push(this.PointData[i]);
    }
    this.preparedata();

    let vis = this.$vis || this.vis;
    if (vis) {
        let clipUrl = this.clipId ? ("url(#" + this.clipId + ")") : "url(#clip)";
        vis.selectAll(".point").remove();
        vis.selectAll(".point")
            .data(this.realdata)
            .enter().append("circle")
            .attr("class", "point")
            .attr("clip-path", clipUrl)
            .attr("r", 4.0)
            .attr("fill-opacity", 0.0)
            .attr("stroke", function (d) {
                return (typeof d.noise !== "undefined" && d.noise === 0) ? "red" : "blue";
            })
            .attr("stroke-width", "1")
            .style("opacity", this.show_peak)
            .attr("cx", function (d) { return d.x; })
            .attr("cy", function (d) { return d.y; });
    }
    this.text();
};

plotit.prototype.update_picked_peaks = function () {
    if (this.stage < 2) {
        let vis = this.$vis || this.vis;
        if (vis) {
            let clipUrl = this.clipId ? ("url(#" + this.clipId + ")") : "url(#clip)";
            vis.selectAll(".point").remove();
            vis.selectAll(".point")
                .data(this.realdata || [])
                .enter().append("circle")
                .attr("class", "point")
                .attr("clip-path", clipUrl)
                .attr("r", 4.0)
                .attr("fill-opacity", 0.0)
                .attr("stroke", function (d) {
                    return (typeof d.noise !== "undefined" && d.noise === 0) ? "red" : "blue";
                })
                .style("opacity", this.show_peak)
                .attr("stroke-width", "1")
                .attr("cx", function (d) { return d.x; })
                .attr("cy", function (d) { return d.y; });
        }
        this.text();
    }
};

plotit.prototype.doref = function () {
    var self = this;
    this.preparedata();

    let vis = this.$vis || this.vis;
    if (vis) {
        vis.selectAll(".point")
            .attr("cx", function (d) { return d.x; })
            .attr("cy", function (d) { return d.y; });

        vis.selectAll(".line")
            .attr('d', function (d) { return self.lineFunc(d); });
    }
    this.text();

    if (typeof this.dss !== "undefined" && this.dss && this.dss2) {
        for (var i = 0; i < this.dss.length; i++) {
            this.dss2[i].cs_x = this.dss[i].cs_x;
            this.dss2[i].cs_y = this.dss[i].cs_y;
        }

        for (var j = 0; j < this.dss2.length; j++) {
            this.dss2[j].x = this.xRange(this.dss2[j].cs_x);
            this.dss2[j].y = this.yRange(this.dss2[j].cs_y);
        }

        if (vis) {
            vis.selectAll(".dss2")
                .attr("cx", function (d) { return d.x; })
                .attr("cy", function (d) { return d.y; });
        }
    }
};

plotit.prototype.dodss = function (data) {
    this.dss = data;
    if (!this.dss) return;

    this.dss2 = [];
    for (var i = 0; i < this.dss.length; i++) {
        this.dss[i].x = this.dss[i].cs_x;
        this.dss[i].y = this.dss[i].cs_y;

        var t = {
            x: this.dss[i].x,
            y: this.dss[i].y,
            cs_x: this.dss[i].cs_x,
            cs_y: this.dss[i].cs_y,
            name: this.dss[i].name,
            color: this.dss[i].color
        };
        this.dss2.push(t);
    }

    this.prepare_dss();

    let vis = this.$vis || this.vis;
    if (vis) {
        let clipUrl = this.clipId ? ("url(#" + this.clipId + ")") : "url(#clip)";
        vis.selectAll(".dss").data([]).exit().remove();
        vis.selectAll(".dss")
            .data(this.dss)
            .enter().append("circle")
            .attr("class", "dss")
            .attr("clip-path", clipUrl)
            .attr("r", 4.0)
            .attr("fill-opacity", 0.0)
            .attr("stroke", function (d) { return d.color; })
            .attr("fill", "red")
            .attr("stroke-width", 2)
            .attr("cx", function (d) { return d.x; })
            .attr("cy", function (d) { return d.y; });

        vis.selectAll(".dss2").data([]).exit().remove();
        vis.selectAll(".dss2")
            .data(this.dss2)
            .enter().append("circle")
            .attr("class", "dss2")
            .attr("clip-path", clipUrl)
            .attr("r", 4.0)
            .attr("fill-opacity", 0.0)
            .attr("stroke", function (d) { return d.color; })
            .attr("stroke-width", 1)
            .attr("cx", function (d) { return d.x; })
            .attr("cy", function (d) { return d.y; });
    }
};

// Auto-reference update with defensive null guard for this.dss
plotit.prototype.ref = function (ref1, ref2) {
    if (!this.dss || !this.dss2) return;
    for (var i = 0; i < this.dss.length; i++) {
        this.dss2[i].cs_x = this.dss[i].cs_x - ref1;
        this.dss2[i].cs_y = this.dss[i].cs_y - ref2;
    }

    for (var j = 0; j < this.dss2.length; j++) {
        this.dss2[j].x = this.xRange(this.dss2[j].cs_x);
        this.dss2[j].y = this.yRange(this.dss2[j].cs_y);
    }

    let vis = this.$vis || this.vis;
    if (vis) {
        vis.selectAll(".dss2").transition()
            .attr("cx", function (d) { return d.x; })
            .attr("cy", function (d) { return d.y; });
    }
};

if (typeof module !== 'undefined' && module.exports) {
    module.exports = plotit;
}
if (typeof window !== 'undefined') {
    window.plotit = plotit;
}
