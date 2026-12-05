describe('3D view center controls', () => {
    beforeEach(() => {
        cy.visit('/index_3d.html');
        cy.window().then(win => {
            win.document.getElementById('main_plot_area').style.display = 'flex';
            const spectrum = {
                x_ppm_start: 10, x_ppm_step: -1, n_direct: 11,
                y_ppm_start: 5, y_ppm_step: -1, n_indirect: 11,
                z_ppm_start: 4, z_ppm_step: -1
            };
            win.spectra_3d = Array.from({ length: 9 }, () => ({ ...spectrum }));
            win.current_x_index = 5;
            win.current_y_index = 5;
            win.current_slice_index = 4;
            win.refresh_xz_view = () => {};
            win.refresh_yz_view = () => {};
            win.draw_slice = index => { win.current_slice_index = index; };
            win.update_1d_traces_from_center = () => {};

            function plot(x, y) {
                const p = {
                    xscale: x.slice(), yscale: y.slice(),
                    xRange: win.d3.scaleLinear().domain(x),
                    yRange: win.d3.scaleLinear().domain(y),
                    contour_plot: { setCamera_ppm() {}, drawScene() {} },
                    reset_axis() {}, update() {},
                    sync_3d_views() { win.sync_3d_views(p, true); },
                    pan_to_center_ppm: win.plotit.prototype.pan_to_center_ppm
                };
                return p;
            }
            win.main_plot = plot([9, 1], [4, -4]);
            win.main_plot_xz = plot([9, 1], [3, -3]);
            win.main_plot_yz = plot([3, -3], [4, -4]);
            win.main_plot_proj = plot([9, 1], [4, -4]);
            win.main_plot_proj_y = plot([9, 1], [3, -3]);
            win.main_plot_proj_x = plot([4, -4], [3, -3]);
            win.update_3d_crosshairs();
        });
    });

    it('sets synchronized centers and slices without changing zoom, and follows subsequent pans', () => {
        cy.get('#view_center_ppm').should('have.value', '5.00 0.00 0.00')
            .clear({ force: true }).type('7.25  -2 1.5{enter}', { force: true })
            .should('have.value', '7.25 -2.00 1.50');

        cy.window().then(win => {
            expect(win.main_plot.xRange.domain()).to.deep.equal([11.25, 3.25]);
            expect(win.main_plot.yRange.domain()).to.deep.equal([2, -6]);
            expect(win.main_plot_xz.yRange.domain()).to.deep.equal([4.5, -1.5]);
            expect(win.main_plot_yz.xRange.domain()).to.deep.equal([4.5, -1.5]);
            expect(win.main_plot_proj_y.yRange.domain()).to.deep.equal([4.5, -1.5]);
            expect(win.main_plot_proj_x.xRange.domain()).to.deep.equal([2, -6]);
            expect(win.current_x_index).to.equal(3);
            expect(win.current_y_index).to.equal(7);
            expect(win.current_slice_index).to.equal(3);
            win.document.activeElement.blur();
            win.main_plot.pan_to_center_ppm('x', 6);
        });
        cy.get('#view_center_ppm').should('have.value', '6.00 -2.00 1.50');
    });

    it('rejects malformed or incomplete coordinates without recentering', () => {
        cy.on('window:alert', message => {
            expect(message).to.contain('three finite ppm values');
        });
        for (const value of ['1 2', '1 2 3 4', '1 x 3', '1 2 Infinity']) {
            cy.get('#view_center_ppm').clear({ force: true }).type(value + '{enter}', { force: true });
        }
        cy.window().then(win => {
            expect(win.main_plot.xRange.domain()).to.deep.equal([9, 1]);
            expect(win.main_plot.yRange.domain()).to.deep.equal([4, -4]);
            expect(win.main_plot_xz.yRange.domain()).to.deep.equal([3, -3]);
        });
    });

    it('keeps edits while focused and rounds only the displayed center', () => {
        cy.get('#view_center_ppm').clear({ force: true }).type('7.256 -2.123 1.567', { force: true });
        cy.window().then(win => win.main_plot.pan_to_center_ppm('x', 6));
        cy.get('#view_center_ppm').should('have.value', '7.256 -2.123 1.567')
            .type('{enter}', { force: true }).should('have.value', '7.26 -2.12 1.57');
        cy.window().then(win => {
            expect((win.main_plot.xRange.domain()[0] + win.main_plot.xRange.domain()[1]) / 2).to.be.closeTo(7.256, 1e-10);
            expect((win.main_plot_xz.yRange.domain()[0] + win.main_plot_xz.yRange.domain()[1]) / 2).to.be.closeTo(1.567, 1e-10);
        });
    });
});
