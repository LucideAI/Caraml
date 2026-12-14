type counter = { mutable count : int; step : int }
let c = { count = 0; step = 5 }
let bump c = c.count <- c.count + c.step
let () = bump c; bump c
let () = print_int c.count; print_newline ()
type account = { owner : string; mutable balance : float }
let a = { owner = "ann"; balance = 10. }
let () = a.balance <- a.balance *. 2.; print_float a.balance; print_newline ()
