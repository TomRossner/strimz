import express from 'express';
import { getCast, getMovieMetadata, getPoster, identifyMovie, getMovies, getMoviesInTheatres, getTrendingMovies, searchMovies, spellcheckQuery } from "../controllers/movies.controller.js";

const moviesRouter = express.Router();

moviesRouter.get('/spell', spellcheckQuery);
moviesRouter.get('/', searchMovies);
moviesRouter.get('/in-theatres', getMoviesInTheatres);
moviesRouter.get('/trending', getTrendingMovies);
moviesRouter.post('/', getMovies);
moviesRouter.get('/metadata/:imdbCode', getMovieMetadata);
moviesRouter.get('/poster', getPoster);
moviesRouter.get('/identify', identifyMovie);
moviesRouter.get('/credits/:imdbCode', getCast);

export default moviesRouter;