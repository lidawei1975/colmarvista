describe('3D viewer trace controls', () => {
    beforeEach(() => {
        cy.visit('/index_3d.html');
        cy.window().then(win => {
            win.document.getElementById('main_plot_area').style.display = 'flex';
            const makePlot = (x, y) => ({
                xRange: win.d3.scaleLinear().domain(x),
                yRange: win.d3.scaleLinear().domain(y),
                update() {}, set_labels() {}
            });
            win.main_plot = makePlot([9, 7], [121, 119]);
            win.main_plot_xz = makePlot([9, 7], [60, 50]);
            win.main_plot_yz = makePlot([60, 50], [121, 119]);
            win.spectra_3d = Array.from({ length: 3 }, (_, z) => ({
                n_direct: 3, n_indirect: 3,
                x_ppm_start: 9, x_ppm_step: -1,
                y_ppm_start: 121, y_ppm_step: -1,
                z_ppm_start: 60, z_ppm_step: -5,
                raw_data: Float32Array.from({ length: 9 }, (_, i) => z * 100 + i)
            }));
            win.last_fid_nuclei = { x: '1H', y: '15N', z: '13C' };
            win.current_x_index = 1;
            win.current_y_index = 1;
            win.current_slice_index = 1;
            win.update_1d_traces_from_center();
        });
    });

    it('renders live experimental and reconstructed traces without saved trace controls', () => {
        cy.window().then(win => {
            win.theoretical_spectra_3d = win.spectra_3d.map(s => ({
                raw_data: Float32Array.from(s.raw_data, value => value + 1000)
            }));
            win.update_1d_traces_from_center();
        });
        cy.get('[id="3d_trace"], .send-3d-trace').should('not.exist');
        cy.get('#vert_trace_box_xy').should('be.visible');
        cy.get('#vert_trace_svg_xy g[clip-path] path').should('have.length', 2).then(paths => {
            expect(paths[0].__data__.map(point => point.value)).to.deep.equal([4, 104, 204]);
            expect(paths[1].__data__.map(point => point.value)).to.deep.equal([1004, 1104, 1204]);
        });
    });

    it('shows the trace on the matching 1H-15N plane and clears it on dataset reset', () => {
        cy.window().then(win => {
            win.last_fid_nuclei = { x: '13C', y: '15N', z: '1H' };
            win.update_1d_traces_from_center();
        });
        cy.get('#vert_trace_box_xy').should('not.be.visible');
        cy.get('#vert_trace_box_yz').should('be.visible');
        cy.get('#vert_trace_svg_yz g[clip-path] path').first().then(path => {
            expect(path[0].__data__.map(point => point.value)).to.deep.equal([103, 104, 105]);
        });
        cy.window().then(win => win.reset_3d_dataset_state());
        cy.get('#vert_trace_box_yz').should('not.be.visible');
    });
});
