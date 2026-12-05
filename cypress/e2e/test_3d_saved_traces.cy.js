describe('Saved 3D carbon traces', () => {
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

    it('saves independent experimental and reconstructed traces and removes only the selected one', () => {
        cy.window().then(win => {
            win.theoretical_spectra_3d = win.spectra_3d.map(s => ({
                raw_data: Float32Array.from(s.raw_data, value => value + 1000)
            }));
            win.update_1d_traces_from_center();
        });
        cy.get('#vert_trace_box_xy .send-3d-trace').should('be.visible').click();
        cy.get('#3d_trace_list > div').should('have.length', 1)
            .first().should('contain.text', '1H: 8.000 ppm, 15N: 120.000 ppm');
        cy.get('#3d_trace_list svg g[clip-path] path').should('have.length', 2)
            .first().then(path => {
                expect(path[0].__data__.map(point => point.value)).to.deep.equal([4, 104, 204]);
            });
        cy.get('#3d_trace_list svg g[clip-path] path').last().then(path => {
            expect(path[0].__data__.map(point => point.value)).to.deep.equal([1004, 1104, 1204]);
        });
        cy.window().then(win => {
            win.main_plot.xRange.domain([8, 6]);
            win.update_1d_traces_from_center();
        });
        cy.get('#vert_trace_box_xy .send-3d-trace').click();
        cy.get('#3d_trace_list > div').should('have.length', 2);
        cy.get('#3d_trace_list > div').first().find('svg g[clip-path] path').first().then(path => {
            expect(path[0].__data__.map(point => point.value)).to.deep.equal([4, 104, 204]);
        });
        cy.get('#3d_trace_list > div').last().should('contain.text', '1H: 7.000 ppm');
        cy.get('#3d_trace_list > div').first().find('button').click();
        cy.get('#3d_trace_list > div').should('have.length', 1).first().should('contain.text', '1H: 7.000 ppm');
    });

    it('saves the carbon trace from a 1H-15N projection when carbon is the y dimension', () => {
        cy.window().then(win => {
            win.last_fid_nuclei = { x: '1H', y: '13C', z: '15N' };
            win.document.getElementById('container_projection_y_view').style.display = 'block';
            win.update_1d_traces_from_center();
        });
        cy.get('#vert_trace_box_proj_y .send-3d-trace').should('be.visible').click();
        cy.get('#3d_trace_list > div').should('contain.text', '1H: 8.000 ppm, 15N: 55.000 ppm');
        cy.get('#3d_trace_list svg g[clip-path] path').first().then(path => {
            expect(path[0].__data__.map(point => point.value)).to.deep.equal([101, 104, 107]);
        });
    });

    it('resizes and zooms saved plots independently, with double-click reset', () => {
        cy.get('#vert_trace_box_xy .send-3d-trace').click().click();
        let initialPath;
        let otherPath;
        let initialHeight;
        cy.get('#3d_trace_list > div').first().should('have.css', 'resize', 'both')
            .then(card => {
                expect(card[0].clientHeight).to.be.greaterThan(240);
                initialPath = card[0].querySelector('g[clip-path] path').getAttribute('d');
                initialHeight = Number(card[0].querySelector('clipPath rect').getAttribute('height'));
            });
        cy.get('#3d_trace_list > div').last().find('g[clip-path] path').first()
            .then(path => { otherPath = path.attr('d'); });
        cy.get('#3d_trace_list > div').first().find('svg').then(svg => {
            const rect = svg[0].getBoundingClientRect();
            cy.wrap(svg).trigger('wheel', {
                eventConstructor: 'WheelEvent', deltaY: -100,
                clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2
            });
        });
        cy.get('#3d_trace_list > div').first().find('g[clip-path] path').first()
            .should(path => expect(path.attr('d')).not.to.equal(initialPath));
        cy.get('#3d_trace_list > div').last().find('g[clip-path] path').first()
            .should(path => expect(path.attr('d')).to.equal(otherPath));
        cy.get('#3d_trace_list > div').first().invoke('css', 'height', '650px');
        cy.get('#3d_trace_list > div').first().find('clipPath rect')
            .should(rect => expect(Number(rect.attr('height'))).to.be.greaterThan(initialHeight + 100));
        let resizedZoomPath;
        cy.get('#3d_trace_list > div').first().find('g[clip-path] path').first()
            .then(path => { resizedZoomPath = path.attr('d'); });
        cy.get('#3d_trace_list > div').first().find('svg').dblclick();
        cy.get('#3d_trace_list > div').first().find('g[clip-path] path').first()
            .should(path => expect(path.attr('d')).not.to.equal(resizedZoomPath));
        cy.get('#3d_trace_list > div').last().find('g[clip-path] path').first()
            .should(path => expect(path.attr('d')).to.equal(otherPath));
    });

    it('reorders and round-trips traces, including zoom, size and reconstruction', () => {
        let transfer;
        let saved;
        cy.window().then(win => {
            win.theoretical_spectra_3d = win.spectra_3d.map(s => ({
                raw_data: Float32Array.from(s.raw_data, value => value + 1000)
            }));
            win.update_1d_traces_from_center();
            cy.stub(win, 'download_binary_file').as('downloadTraces');
            transfer = new win.DataTransfer();
        });
        cy.get('#vert_trace_box_xy .send-3d-trace').click();
        cy.window().then(win => {
            win.main_plot.xRange.domain([8, 6]);
            win.update_1d_traces_from_center();
        });
        cy.get('#vert_trace_box_xy .send-3d-trace').click();
        cy.get('#3d_trace_list > div').first().invoke('css', 'height', '650px');
        cy.get('#3d_trace_list > div').first().find('svg').then(svg => {
            const rect = svg[0].getBoundingClientRect();
            cy.wrap(svg).trigger('wheel', {
                eventConstructor: 'WheelEvent', deltaY: -100,
                clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2
            });
        });
        cy.window().then(win => {
            const cards = win.document.getElementById('3d_trace_list').children;
            const rect = cards[1].getBoundingClientRect();
            const options = { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: rect.right - 5 };
            cards[0].querySelector('[draggable=true]').dispatchEvent(new win.DragEvent('dragstart', options));
            cards[1].dispatchEvent(new win.DragEvent('dragover', options));
            cards[1].dispatchEvent(new win.DragEvent('drop', options));
        });
        cy.get('#3d_trace_list > div').first().should('contain.text', '1H: 7.000 ppm');
        cy.contains('#3d_trace button', 'Save traces').click();
        cy.get('@downloadTraces').should('have.been.calledOnce').then(stub => {
            const args = stub.firstCall.args;
            expect(args[1]).to.equal('3d_traces.json');
            saved = JSON.parse(new TextDecoder().decode(args[0]));
            expect(saved.traces.map(trace => trace.h_ppm)).to.deep.equal([7, 8]);
            expect(saved.traces[1].height).to.equal(650);
            expect(saved.traces[1].domain).not.to.deep.equal(saved.traces[1].initial_domain);
            expect(saved.traces[1].recon.map(point => point.value)).to.deep.equal([1004, 1104, 1204]);
        });
        cy.then(() => {
            cy.get('#load_3d_traces_file').selectFile({
                contents: Cypress.Buffer.from(JSON.stringify(saved)), fileName: 'traces.json'
            }, { force: true });
        });
        cy.get('#3d_trace_list > div').should('have.length', 4);
        cy.get('#3d_trace_list > div button').each(button => cy.wrap(button).click());
        cy.window().then(win => { win.spectra_3d = []; });
        cy.then(() => {
            cy.get('#load_3d_traces_file').selectFile({
                contents: Cypress.Buffer.from(JSON.stringify(saved)), fileName: 'traces.json'
            }, { force: true });
        });
        cy.get('#3d_trace_list > div').should('have.length', 2);
        cy.get('#3d_trace_list > div').first().should('contain.text', '1H: 7.000 ppm');
        cy.get('#3d_trace_list > div').last().should('contain.text', '1H: 8.000 ppm')
            .should('have.css', 'height', '650px');
        cy.get('#3d_trace_list > div').last().find('g[clip-path] path').should('have.length', 2)
            .first().then(path => {
                expect(path[0].__data__.map(point => point.value)).to.deep.equal([4, 104, 204]);
            });
        cy.contains('#3d_trace button', 'Save traces').click();
        cy.get('@downloadTraces').should('have.been.calledTwice').then(stub => {
            const roundtrip = JSON.parse(new TextDecoder().decode(stub.secondCall.args[0]));
            expect(roundtrip.traces).to.deep.equal(saved.traces);
        });
    });

    it('rejects invalid trace files without changing the existing collection', () => {
        cy.get('#vert_trace_box_xy .send-3d-trace').click();
        cy.on('window:alert', message => {
            expect(message).to.match(/trace file/i);
        });
        for (const contents of ['not json', JSON.stringify({
            format: 'colmarvista-3d-traces', version: 1, traces: [{ h_ppm: 8 }]
        })]) {
            cy.get('#load_3d_traces_file').selectFile({
                contents: Cypress.Buffer.from(contents), fileName: 'bad.json'
            }, { force: true });
        }
        cy.get('#3d_trace_list > div').should('have.length', 1)
            .first().should('contain.text', '1H: 8.000 ppm');
    });

    it('uses the correct plane for a different nucleus order and clears traces on dataset reset', () => {
        cy.window().then(win => {
            win.last_fid_nuclei = { x: '13C', y: '15N', z: '1H' };
            win.update_1d_traces_from_center();
        });
        cy.get('#vert_trace_box_xy .send-3d-trace').should('not.be.visible');
        cy.get('#vert_trace_box_yz .send-3d-trace').should('be.visible').click();
        cy.get('#3d_trace_list > div').should('have.length', 1)
            .first().should('contain.text', '1H: 55.000 ppm, 15N: 120.000 ppm');
        cy.get('#3d_trace_list svg g[clip-path] path').first().then(path => {
            expect(path[0].__data__.map(point => point.value)).to.deep.equal([103, 104, 105]);
        });
        cy.window().then(win => win.reset_3d_dataset_state());
        cy.get('#3d_trace_list > div').should('have.length', 0);
    });

    it('does not offer saving when the remaining dimension is not carbon', () => {
        cy.window().then(win => {
            win.last_fid_nuclei = { x: '1H', y: '15N', z: '1H' };
            win.update_1d_traces_from_center();
        });
        cy.get('#vert_trace_box_xy').should('be.visible')
            .find('.send-3d-trace').should('not.be.visible');
    });
});
